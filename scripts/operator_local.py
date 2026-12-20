"""Serve the dashboard on loopback using the existing authenticated AWS project session."""
import argparse
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import re
from urllib.parse import urlsplit

from botocore.exceptions import BotoCoreError, ClientError

from frostwatch.workload import Workload
from infrastructure.aws_session import Deployment, owned_stack, session_for
from infrastructure.operator_api import error, operator_request
from infrastructure.operator_journal import DynamoJournal
from infrastructure.settings import PROFILE


PORT = 5174
HOSTS = {f"localhost:{PORT}", f"127.0.0.1:{PORT}"}
DASHBOARD = Path(__file__).resolve().parents[1] / "dashboard" / "dist"


class LocalOperator:
    def __init__(self, profile):
        self.session = session_for(profile)
        self.workload = Workload.load()
        self.cloudformation = self.session.client("cloudformation")
        deployment = Deployment.load(self.session, self.workload)
        self.stack_id = deployment.stack_id
        self.sts = self.session.client("sts")
        self.lambda_client = self.session.client("lambda")
        self.workers = [deployment.outputs["WatcherName"], deployment.outputs["ResponderName"]]
        self.journal = DynamoJournal(self.session.client("dynamodb"),
                                     deployment.outputs["IncidentJournalName"], self.workload.workload_id)
        self.telemetry_table = (self.session.resource("dynamodb").Table(deployment.outputs["TelemetryTableName"])
                                if deployment.outputs.get("TelemetryIngestName") else None)
        self.actor()

    def actor(self):
        identity = self.sts.get_caller_identity()
        if identity["Account"] != self.stack_id.split(":")[4]:
            raise ValueError("AWS session does not own the Frostwatch stack")
        return identity["Arn"]

    def live_apply(self):
        stack = owned_stack(self.cloudformation)
        if stack["StackId"] != self.stack_id or stack["StackStatus"] not in {
                "CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}:
            return False
        # Report the actual deployed execution gates, including a reviewed direct demo update.
        functions = [self.lambda_client.get_function_configuration(FunctionName=name) for name in self.workers]
        return all(function.get("LastUpdateStatus") == "Successful"
                   and function.get("Environment", {}).get("Variables", {}).get("LIVE_APPLY") == "true"
                   for function in functions)

    def request(self, method, path, body=None):
        params = {}
        resource = path
        if match := re.fullmatch(r"/workloads/([^/]+)/(metrics|pause)", path):
            params["workloadId"] = match[1]
            resource = "/workloads/{workloadId}/" + match[2]
        elif match := re.fullmatch(r"/incidents/([^/]+)(/(approve|reject))?", path):
            params["incidentId"] = match[1]
            resource = "/incidents/{incidentId}" + (match[2] or "")
        try:
            actor = self.actor() if method == "POST" else "local-operator"
            live_apply = self.live_apply() if method == "POST" or resource == "/health" else False
            return operator_request({"httpMethod": method, "resource": resource, "pathParameters": params,
                                     "body": body}, self.workload, self.journal, actor=actor,
                                    live_apply=live_apply, telemetry_table=self.telemetry_table)
        except (BotoCoreError, ClientError, ValueError):
            return error(503, "aws_session_unavailable", None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default=PROFILE)
    args = parser.parse_args()
    if not (DASHBOARD / "index.html").is_file():
        parser.error("Build the dashboard with npm run build first.")
    operator = LocalOperator(args.profile)

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(DASHBOARD), **kwargs)

        def send_api(self, response):
            self.send_response(response["statusCode"])
            for name, value in response["headers"].items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(response["body"].encode())

        def do_GET(self):
            if self.headers.get("Host") not in HOSTS:
                return self.send_error(403)
            path = urlsplit(self.path).path
            if path.startswith("/operator/"):
                return self.send_api(operator.request("GET", path.removeprefix("/operator")))
            return super().do_GET()

        def do_POST(self):
            host = self.headers.get("Host")
            path = urlsplit(self.path).path
            if host not in HOSTS or self.headers.get("Origin") != f"http://{host}":
                return self.send_api(error(403, "local_origin_required", None))
            if not path.startswith("/operator/") or self.headers.get_content_type() != "application/json":
                return self.send_api(error(400, "invalid_request", None))
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 512:
                    raise ValueError("invalid body length")
                body = self.rfile.read(length).decode("utf-8")
            except (ValueError, UnicodeError):
                return self.send_api(error(400, "invalid_body", None))
            return self.send_api(operator.request("POST", path.removeprefix("/operator"), body))

    with HTTPServer(("127.0.0.1", PORT), Handler) as server:
        print(f"Frostwatch local operator: http://localhost:{PORT}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
