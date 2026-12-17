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
    parser = argparse.ArgumentParser(description="Publish a Vite build to the owned Amplify demo branch.")
    parser.add_argument("--profile", default=PROFILE)
    parser.add_argument("--dist", type=Path, default=Path(".local/storefront-dist"))
    args = parser.parse_args()
    session = session_for(args.profile)
    outputs = Deployment.load(session, Workload.load()).outputs
    if not outputs.get("StorefrontAppId"):
        parser.error("Enable the storefront in the demo stack before publishing.")
    if not (args.dist / "index.html").is_file():
        parser.error("The Vite build directory must contain index.html at its root.")
    api_url = outputs["BaseUrl"].rstrip("/").encode()
    if not any(api_url in asset.read_bytes() for asset in args.dist.glob("assets/*.js")):
        parser.error("Build the storefront with VITE_API_BASE_URL set to the deployed API URL.")

    bundle = BytesIO()
    with ZipFile(bundle, "w", ZIP_DEFLATED) as archive:
        for file in sorted(args.dist.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(args.dist).as_posix())
    amplify = session.client("amplify")
    destination = {"appId": outputs["StorefrontAppId"], "branchName": outputs["ApiStage"]}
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
            print(f"Amplify job {job_id} succeeded. {outputs['StorefrontUrl']}")
            return
        if status in {"FAILED", "CANCELLED"}:
            raise SystemExit(f"Amplify job {job_id} ended in {status}.")
        sleep(5)
    raise SystemExit(f"Amplify job {job_id} is still running. Check the branch in the AWS Management Console.")


if __name__ == "__main__":
    main()
