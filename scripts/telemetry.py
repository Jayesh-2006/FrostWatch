import argparse
import json
from datetime import datetime, timedelta, timezone

from frostwatch.aws_telemetry import CloudWatchEvidence, persist
from frostwatch.telemetry import Window
from frostwatch.workload import Workload
from infrastructure.aws_session import Deployment, session_for
from infrastructure.settings import PROFILE


def main():
    parser = argparse.ArgumentParser(description="Read complete UTC minutes from the deployed workload logs.")
    parser.add_argument("--profile", default=PROFILE)
    parser.add_argument("--minutes", type=int)
    parser.add_argument("--lag-seconds", type=int, default=120)
    parser.add_argument("--end", help="UTC minute boundary, e.g. 2026-12-17T12:30:00+00:00")
    parser.add_argument("--persist", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.lag_seconds <= 600:
        parser.error("Lag must be between 0 and 600 seconds.")
    workload = Workload.load()
    end = (datetime.fromisoformat(args.end.replace("Z", "+00:00")) if args.end else
           (datetime.now(timezone.utc) - timedelta(seconds=args.lag_seconds)).replace(second=0, microsecond=0))
    window = Window(end - timedelta(minutes=args.minutes if args.minutes is not None else workload.window_minutes), end)
    if window.end > datetime.now(timezone.utc):
        parser.error("Window must end in the past.")
    session = session_for(args.profile)
    outputs = Deployment.load(session, workload).outputs
    provider = CloudWatchEvidence(session.client("logs"), outputs["AppLogGroup"], outputs["WafLogGroup"],
                                  outputs["WebAclArn"], outputs["ApiStage"], outputs["RestApiId"])
    evidence = provider.query(window, workload)
    result = {"summary": evidence.summary, "minutes": evidence.minutes}
    if args.persist:
        result["records_written"] = persist(session.client("dynamodb"), outputs["TelemetryTableName"],
                                            workload, evidence)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
