"""Lightweight local HTTP server translating HTTP requests into Lambda proxy events."""

from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
import sys
from urllib.parse import parse_qs, urlsplit

from .config import Settings
from .handler import create_service, handle_api_event


def make_handler_class(service):
    class LambdaProxyHTTPHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _dispatch(self) -> None:
            parsed = urlsplit(self.path)
            content_length = int(self.headers.get("Content-Length", "0") or "0")
            body_bytes = self.rfile.read(content_length) if content_length > 0 else b""
            query_params = {
                k: vals[-1] for k, vals in parse_qs(parsed.query, keep_blank_values=False).items() if vals
            }
            headers = {k: v for k, v in self.headers.items()}

            event = {
                "httpMethod": self.command,
                "path": parsed.path,
                "resource": parsed.path,
                "headers": headers,
                "queryStringParameters": query_params or None,
                "body": body_bytes.decode("utf-8") if body_bytes else None,
                "isBase64Encoded": False,
                "requestContext": {
                    "stage": "local",
                },
            }
            resp = handle_api_event(event, None, service=service)
            resp_body = resp.get("body", "").encode("utf-8")

            self.send_response(int(resp["statusCode"]))
            for h_key, h_val in (resp.get("headers") or {}).items():
                self.send_header(h_key, h_val)
            self.send_header("Content-Length", str(len(resp_body)))
            self.end_headers()
            if resp_body and self.command != "HEAD":
                self.wfile.write(resp_body)

        def do_GET(self) -> None:
            self._dispatch()

        def do_POST(self) -> None:
            self._dispatch()

        def do_PUT(self) -> None:
            self._dispatch()

        def do_DELETE(self) -> None:
            self._dispatch()

        def do_OPTIONS(self) -> None:
            self._dispatch()

        def log_message(self, format: str, *args) -> None:
            # Suppress raw BaseHTTPRequestHandler logs so stdout stays clean JSON telemetry.
            return

    return LambdaProxyHTTPHandler


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Frosty Finds backend locally")
    parser.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8000")))
    args = parser.parse_args(argv)

    settings = Settings.from_env()
    service = create_service(settings)
    server = ThreadingHTTPServer((args.host, args.port), make_handler_class(service))
    sys.stderr.write(
        f"Frosty Finds backend listening on http://{args.host}:{args.port} "
        f"(storage={settings.storage_backend}, workload_id={settings.workload_id})\n"
    )
    sys.stderr.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
