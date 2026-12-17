"""Run a bounded read-only operator API smoke using a temporary Cognito reader."""
import json
from secrets import token_urlsafe
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

from frostwatch.workload import Workload
from infrastructure.aws_session import Deployment, session_for


def request(url, path, origin, *, token=None, method="GET"):
    headers = {"Origin": origin}
    if token:
        headers["Authorization"] = "Bearer " + token
    if method == "OPTIONS":
        headers.update({"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization"})
    try:
        response = urlopen(Request(url.rstrip("/") + path, method=method, headers=headers), timeout=8)
    except HTTPError as error:
        response = error
    with response:
        data = response.read()
        return response.code, json.loads(data) if data else {}, response.headers.get("Access-Control-Allow-Origin")


def main():
    session = session_for()
    workload = Workload.load()
    outputs = Deployment.load(session, workload).outputs
    url = outputs["OperatorApiUrl"]
    origin = outputs["OperatorOriginUrl"]
    client = session.client("cognito-idp")
    pool = {"UserPoolId": outputs["OperatorUserPoolId"]}
    username = "reader-smoke-" + uuid4().hex[:12]
    password = "Aa8!" + token_urlsafe(27)

    def check(path, expected, **options):
        sleep(.55)
        code, payload, cors = request(url, path, origin, **options)
        if code != expected or cors != origin:
            raise RuntimeError(f"{options.get('method', 'GET')} {path}: expected {expected} and CORS, received {code}")
        print(f"{options.get('method', 'GET')} {path}: {code}")
        return payload

    check("/health", 204, method="OPTIONS")
    check("/health", 401)
    client.admin_create_user(**pool, Username=username, TemporaryPassword=password, MessageAction="SUPPRESS")
    try:
        client.admin_set_user_password(**pool, Username=username, Password=password, Permanent=True)

        def authenticate():
            return client.admin_initiate_auth(**pool, ClientId=outputs["OperatorClientId"],
                                              AuthFlow="ADMIN_USER_PASSWORD_AUTH",
                                              AuthParameters={"USERNAME": username, "PASSWORD": password})[
                                                  "AuthenticationResult"]

        check("/health", 403, token=authenticate()["AccessToken"])
        client.admin_add_user_to_group(**pool, Username=username, GroupName="readers")
        tokens = authenticate()
        token = tokens["AccessToken"]
        health = check("/health", 200, token=token)
        if health.get("live_apply_enabled") is not False:
            raise RuntimeError("Expected the smoke deployment to have live applies disabled.")
        metrics_path = f"/workloads/{workload.workload_id}/metrics"
        metrics = check(metrics_path, 200, token=token)
        capture = metrics.get("telemetry")
        print(f"Telemetry: {len(capture['minutes'])} minutes" if capture else "Telemetry: awaiting first collection")
        incidents = check("/incidents", 200, token=token)["incidents"]
        if incidents:
            check("/incidents/" + incidents[0]["incident_id"], 200, token=token)
        check("/incidents/" + str(uuid4()), 404, token=token)
        check(f"/workloads/{workload.workload_id}/pause", 403, token=token, method="POST")
        check("/health", 401, token=tokens["IdToken"])
    finally:
        client.admin_delete_user(**pool, Username=username)
        print("Temporary Cognito reader deleted.")

    code, payload, _ = request(outputs["BaseUrl"], workload.routes["health"], origin)
    if code != 200 or payload.get("ok") is not True:
        raise RuntimeError(f"Storefront workload health failed with HTTP {code}")
    print("Storefront workload health: 200")


if __name__ == "__main__":
    main()
