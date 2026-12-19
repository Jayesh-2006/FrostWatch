import argparse
from io import BytesIO
from pathlib import Path
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zipfile import ZIP_DEFLATED, ZipFile

from frostwatch.workload import Workload
from infrastructure.aws_session import Deployment, session_for
from infrastructure.settings import PROFILE


def main():
    parser = argparse.ArgumentParser(description="Publish a Vite build to an owned Amplify branch.")
    parser.add_argument("--profile", default=PROFILE)
    parser.add_argument("--dist", type=Path)
    parser.add_argument("--dashboard", action="store_true", help="Publish the operator dashboard instead of the storefront")
    args = parser.parse_args()
    session = session_for(args.profile)
    outputs = Deployment.load(session, Workload.load()).outputs
    app_key, url_key, api_key = ("OperatorDashboardAppId", "OperatorDashboardUrl", "OperatorApiUrl") if args.dashboard else (
        "StorefrontAppId", "StorefrontUrl", "BaseUrl")
    args.dist = args.dist or Path("dashboard/dist" if args.dashboard else ".local/storefront-dist")
    if not outputs.get(app_key):
        parser.error("Enable the selected Amplify app in the demo stack before publishing.")
    if not (args.dist / "index.html").is_file():
        parser.error("The Vite build directory must contain index.html at its root.")
    api_url = outputs[api_key].rstrip("/").encode()
    if not any(api_url in asset.read_bytes() for asset in args.dist.glob("assets/*.js")):
        parser.error("Build with the selected deployed API URL before publishing.")
    if args.dashboard:
        assets = b"".join(asset.read_bytes() for asset in args.dist.glob("assets/*.js"))
        for output in ("OperatorClientId", "OperatorLoginUrl", "OperatorRedirectUrl"):
            if outputs[output].encode() not in assets:
                parser.error(f"Dashboard build is missing {output}; rebuild with hosted Cognito settings.")

    bundle = BytesIO()
    with ZipFile(bundle, "w", ZIP_DEFLATED) as archive:
        for file in sorted(args.dist.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(args.dist).as_posix())
    amplify = session.client("amplify")
    destination = {"appId": outputs[app_key], "branchName": "operator" if args.dashboard else outputs["ApiStage"]}
    job = amplify.create_deployment(**destination)
    try:
        with urlopen(Request(job["zipUploadUrl"], data=bundle.getvalue(), method="PUT"), timeout=60):
            pass
    except HTTPError as error:
        raise SystemExit(f"Amplify bundle upload returned HTTP {error.code}.") from None
    except (URLError, TimeoutError):
        raise SystemExit("Amplify bundle upload could not complete.") from None
    job_id = job["jobId"]
    amplify.start_deployment(**destination, jobId=job_id)
    for _ in range(60):
        status = amplify.get_job(**destination, jobId=job_id)["job"]["summary"]["status"]
        if status == "SUCCEED":
            print(f"Amplify job {job_id} succeeded. {outputs[url_key]}")
            return
        if status in {"FAILED", "CANCELLED"}:
            raise SystemExit(f"Amplify job {job_id} ended in {status}.")
        sleep(5)
    raise SystemExit(f"Amplify job {job_id} is still running. Check the branch in the AWS Management Console.")


if __name__ == "__main__":
    main()
