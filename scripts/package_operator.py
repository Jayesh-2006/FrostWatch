"""Build the Python 3.12 x86-64 Lambda deployment package."""
import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


SOURCES = ("frostwatch", "infrastructure", "config", "simulator")
REQUIREMENTS = ("cedarpy==4.12.2", "strands-agents==1.70.0", "boto3==1.42.50")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path(".local/operator.zip"))
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as path:
        wheel_tree = Path(path)
        subprocess.run(["uv", "pip", "install", "--no-cache", "--only-binary", ":all:",
                        "--python-platform", "x86_64-manylinux_2_34", "--python-version", "3.12",
                        "--target", path, *REQUIREMENTS], check=True)
        with ZipFile(args.output, "w") as archive:
            for tree, parent in [(wheel_tree, wheel_tree), *((root / source, root) for source in SOURCES)]:
                for file in sorted(tree.rglob("*")):
                    name = file.relative_to(parent)
                    if file.is_file() and not {"__pycache__", "bin"}.intersection(name.parts):
                        archive.writestr(ZipInfo(name.as_posix()), file.read_bytes(), compress_type=ZIP_DEFLATED)
            uncompressed = sum(info.file_size for info in archive.infolist())
            if uncompressed > 250 * 1024 * 1024:
                raise ValueError(f"Package exceeds Lambda's uncompressed size limit ({uncompressed} bytes).")
    print(f"{args.output}: {args.output.stat().st_size:,} bytes zipped, {uncompressed:,} bytes expanded")


if __name__ == "__main__":
    main()
