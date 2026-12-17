import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def main():
    parser = argparse.ArgumentParser(description="Package the Antigravity Python backend for Lambda.")
    parser.add_argument("--backend", type=Path, default=Path("demo_store/backend"))
    parser.add_argument("--output", type=Path, default=Path(".local/demo-store.zip"))
    args = parser.parse_args()
    source = args.backend / "app"
    if not (source / "handler.py").is_file():
        parser.error("The demo backend handler is missing.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output, "w") as archive:
        for path in sorted(source.rglob("*.py")):
            name = path.relative_to(args.backend).as_posix()
            archive.writestr(ZipInfo(name), path.read_bytes(), compress_type=ZIP_DEFLATED)
        adapter = Path(__file__).resolve().parents[1] / "infrastructure/demo_gateway.py"
        archive.writestr(ZipInfo("demo_gateway.py"), adapter.read_bytes(), compress_type=ZIP_DEFLATED)
    print(args.output)


if __name__ == "__main__":
    main()
