"""Release builder and offline verifier. No archive extraction on the host."""

import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from database import FILES

ASSETS = ("image.tar", *FILES, "enabled")
FORMATS = set(
    "png jpg jpeg webp gif pdf doc docx xls xlsx csv ppt pptx rtf txt odt ods odp zip rar 7z tar gz tar.gz bz2 xz".split()
)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024**2), b""):
            h.update(chunk)
    return h.hexdigest()


def validate(folder, key, floor=0):
    expected = {*ASSETS, "manifest.json", "manifest.sig"}
    if {p.name for p in folder.iterdir()} != expected or any(
        p.is_symlink() or not p.is_file() for p in folder.iterdir()
    ):
        raise ValueError("Unexpected bundle contents")
    subprocess.run(
        [
            "openssl",
            "dgst",
            "-sha256",
            "-verify",
            key,
            "-signature",
            folder / "manifest.sig",
            folder / "manifest.json",
        ],
        check=True,
        capture_output=True,
    )
    m = json.loads((folder / "manifest.json").read_text())
    if (
        m["schema"] != "spark-scanner-v3"
        or type(m["version"]) is not int
        or not floor < m["version"] < 10**16
    ):
        raise ValueError("Invalid or replayed release")
    if not re.fullmatch("sha256:[0-9a-f]{64}", m["image"]):
        raise ValueError("Invalid image ID")
    if m["sha256"] != {n: digest(folder / n) for n in ASSETS}:
        raise ValueError("Bundle hash mismatch")
    if not set((folder / "enabled").read_text().split()) <= FORMATS:
        raise ValueError("Unsupported extension")
    return m


def build(version, image, db, policy, key, out):
    before = {n: digest(db / n) for n in FILES}
    out.mkdir(mode=0o700)
    image_id = subprocess.check_output(
        ["docker", "image", "inspect", "--format", "{{.Id}}", image], text=True
    ).strip()
    subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--network=none",
            "--security-opt=no-new-privileges:true",
            "--user=65532:65532",
            "--tmpfs=/tmp:size=128m,noexec,nosuid,nodev",
            "--pids-limit=64",
            "--memory=3g",
            "--cpus=2",
            "--read-only",
            "--cap-drop=ALL",
            "-v",
            str(db.resolve()) + ":/var/lib/clamav:ro",
            "--entrypoint",
            "python3",
            image_id,
            "-B",
            "worker.py",
            "--test",
        ],
        check=True,
    )
    subprocess.run(
        ["docker", "image", "save", "-o", out / "image.tar", image_id], check=True
    )
    for name in FILES:
        shutil.copyfile(db / name, out / name)
    shutil.copyfile(policy, out / "enabled")
    if any(digest(out / n) != before[n] for n in FILES):
        raise ValueError("Database changed during acceptance")
    if not set((out / "enabled").read_text().split()) <= FORMATS:
        raise ValueError("Unsupported extension")
    manifest = dict(
        schema="spark-scanner-v3",
        version=int(version),
        image=image_id,
        sha256={n: digest(out / n) for n in ASSETS},
    )
    (out / "manifest.json").write_text(json.dumps(manifest, sort_keys=True))
    subprocess.run(
        [
            "openssl",
            "dgst",
            "-sha256",
            "-sign",
            key,
            "-out",
            out / "manifest.sig",
            out / "manifest.json",
        ],
        check=True,
    )


if __name__ == "__main__":
    version, image, db, policy, key, out = sys.argv[1:]
    build(version, image, Path(db), Path(policy), Path(key), Path(out))
