"""Run once on an authorized release host using the vendor FreshClam client."""

import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sys
import tempfile
from database import verify, FILES


def acquire(cache, output):
    if os.geteuid() == 0 or output.exists():
        raise ValueError(
            "Use a dedicated non-root release account and a new export directory"
        )
    for exe in ("freshclam", "sigtool"):
        version = subprocess.check_output([exe, "--version"], text=True)
        if not re.match(r"^ClamAV 1\.4\.7(?:/|\s|$)", version):
            raise ValueError("Release tools must be ClamAV 1.4.7")
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    if cache.stat().st_uid != os.geteuid() or cache.stat().st_mode & 0o077:
        raise ValueError("Release cache must be private")
    config = cache / "freshclam.conf"
    config.write_text(
        "DatabaseOwner "
        + pwd.getpwuid(os.geteuid()).pw_name
        + "\nDatabaseMirror database.clamav.net\nScriptedUpdates no\nTestDatabases yes\n"
    )
    # Preserve FreshClam state and CDN cooldowns between invocations.
    subprocess.run(
        ["freshclam", "--config-file=" + str(config), "--datadir=" + str(cache)],
        check=True,
        timeout=1800,
    )
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp)
        for name in FILES:
            src = cache / name
            if (
                src.is_symlink()
                or not src.is_file()
                or src.with_suffix(".cld").exists()
            ):
                raise ValueError("Full vendor CVD required")
            shutil.copyfile(src, stage / name)
            (stage / name).chmod(0o444)
        versions = verify(stage)
        stage.chmod(0o755)
        stage.rename(output)
        print("Verified CVD export", versions)


if __name__ == "__main__":
    os.umask(0o077)
    acquire(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).absolute())
