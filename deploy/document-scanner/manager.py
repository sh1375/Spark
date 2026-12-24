"""Root-only Manager backend. All installation inputs are local."""

import fcntl
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from bundle import ASSETS, validate, digest
from database import FILES

ROOT = Path("/var/lib/spark-scanner")
KEY = Path("/etc/spark/scanner-release.pub")
HERE = Path(__file__).resolve().parent


def run(*args, env=None, timeout=300):
    return subprocess.check_output(args, text=True, timeout=timeout, env=env).strip()


def atomic(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
        os.fchmod(f.fileno(), mode)
    os.replace(f.name, path)


def verify_tls(tls, host):
    for option, name in (("-verify_hostname", host), ("-verify_ip", "127.0.0.1")):
        run(
            "openssl", "verify", "-x509_strict", "-purpose", "sslserver",
            "-trusted", tls / "ca.crt", option, name, tls / "server.crt",
        )


def issue(folder, host):
    if not re.fullmatch(r"spark-scan-[0-9]{1,16}", host):
        raise ValueError("Invalid scanner DNS name")
    tls = folder / "tls"
    tls.mkdir(mode=0o755)
    tls.chmod(0o755)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        ca = Path(tmp) / "key"
        csr = Path(tmp) / "csr"
        ext = Path(tmp) / "ext"
        ext.write_text(
            f"subjectAltName=DNS:{host},IP:127.0.0.1\n"
            "basicConstraints=critical,CA:FALSE\n"
            "keyUsage=critical,digitalSignature\n"
            "extendedKeyUsage=serverAuth\n"
            "subjectKeyIdentifier=hash\n"
            "authorityKeyIdentifier=keyid:always\n"
        )
        run(
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-nodes",
            "-days",
            "730",
            "-subj",
            "/CN=Spark Scanner CA",
            "-addext",
            "basicConstraints=critical,CA:TRUE,pathlen:0",
            "-addext",
            "keyUsage=critical,keyCertSign,cRLSign",
            "-addext",
            "subjectKeyIdentifier=hash",
            "-keyout",
            ca,
            "-out",
            tls / "ca.crt",
        )
        run(
            "openssl",
            "req",
            "-new",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-nodes",
            "-subj",
            "/CN=" + host,
            "-keyout",
            tls / "server.key",
            "-out",
            csr,
        )
        run(
            "openssl",
            "x509",
            "-req",
            "-in",
            csr,
            "-CA",
            tls / "ca.crt",
            "-CAkey",
            ca,
            "-CAserial",
            Path(tmp) / "ca.srl",
            "-CAcreateserial",
            "-days",
            "365",
            "-extfile",
            ext,
            "-out",
            tls / "server.crt",
        )
    verify_tls(tls, host)
    (tls / "server.key").chmod(0o600)
    for item in tls.glob("*.crt"):
        item.chmod(0o644)
    os.chown(tls / "server.key", 65532, 65532)
    return dict(host=host, ca=(tls / "ca.crt").read_text())


def compose(folder, *args):
    m = json.loads((folder / "manifest.json").read_text())
    tag = "spark-scanner-local:v" + str(m["version"])
    if run("docker", "image", "inspect", "--format", "{{.Id}}", tag) != m["image"]:
        raise ValueError("Image ID changed")
    env = dict(
        os.environ,
        SCAN_IMAGE=tag,
        SCAN_DIR=str(folder),
        SCAN_HOST="spark-scan-" + folder.name,
    )
    return run(
        "docker",
        "compose",
        "-p",
        "sparkscan" + folder.name,
        "-f",
        folder / "compose.yaml",
        *args,
        env=env,
        timeout=480 if "--wait" in args else 300,
    )


def network(folder, edge):
    name = "sparkscan" + folder.name + "_isolated"
    if run("docker", "network", "inspect", "-f", "{{.Internal}}", name) != "true":
        raise ValueError("External network refused")
    ids = run(
        "docker",
        "network",
        "inspect",
        "-f",
        "{{range .Containers}}{{println .Name}}{{end}}",
        name,
    ).split()
    if run("docker", "inspect", "-f", "{{.Name}}", edge).lstrip("/") not in ids:
        run("docker", "network", "connect", name, edge)


def stop(folder, edge):
    try:
        run(
            "docker",
            "network",
            "disconnect",
            "sparkscan" + folder.name + "_isolated",
            edge,
        )
    except subprocess.CalledProcessError:
        pass
    compose(folder, "down")


def publish(folder, mount):
    config = (folder / "scanner.json").read_text()
    host = "spark-scan-" + folder.name
    tls = folder / "tls"
    if json.loads(config) != dict(host=host, ca=(tls / "ca.crt").read_text()):
        raise ValueError("Scanner trust configuration mismatch")
    verify_tls(tls, host)
    dest = mount / "main/scanner.json"
    if not dest.is_file() or dest.read_text() != config:
        atomic(dest, config, 0o644)


def install(source, state, db_only):
    floor = state.get("floor", 0)
    if {p.name for p in source.iterdir()} != {*ASSETS, "manifest.json", "manifest.sig"}:
        raise ValueError("Unexpected bundle contents")
    if source.is_symlink() or any(
        p.is_symlink() or not p.is_file() for p in source.iterdir()
    ):
        raise ValueError("Regular local bundle required")
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        tmp = Path(temp)
        for n in (*ASSETS, "manifest.json", "manifest.sig"):
            shutil.copyfile(source / n, tmp / n)
        m = validate(tmp, KEY, floor)
        if db_only:
            old = ROOT / str(state["current"])
            if (
                m["image"] != state["image"]
                or (tmp / "enabled").read_bytes() != (old / "tls/enabled").read_bytes()
            ):
                raise ValueError("Database update cannot change engine or formats")
        run("docker", "image", "load", "-i", tmp / "image.tar")
        run("docker", "tag", m["image"], "spark-scanner-local:v" + str(m["version"]))
        (tmp / "image.tar").unlink()
        (tmp / "ipc").mkdir(mode=0o700)
        os.chown(tmp / "ipc", 65532, 65532)
        db = tmp / "db"
        db.mkdir()
        db.chmod(0o755)
        for name in FILES:
            (tmp / name).rename(db / name)
            (db / name).chmod(0o444)
        config = issue(tmp, "spark-scan-" + str(m["version"]))
        (tmp / "enabled").rename(tmp / "tls/enabled")
        (tmp / "tls/enabled").chmod(0o444)
        atomic(tmp / "scanner.json", json.dumps(config))
        shutil.copyfile(HERE / "compose.yaml", tmp / "compose.yaml")
        folder = ROOT / str(m["version"])
        tmp.rename(folder)
    return folder


def check_installed(folder):
    run(
        "openssl",
        "dgst",
        "-sha256",
        "-verify",
        KEY,
        "-signature",
        folder / "manifest.sig",
        folder / "manifest.json",
    )
    m = json.loads((folder / "manifest.json").read_text())
    if m["schema"] != "spark-scanner-v3" or str(m["version"]) != folder.name:
        raise ValueError("Release mismatch")
    for name in (*FILES, "enabled"):
        path = folder / ("tls" if name == "enabled" else "db") / name
        if digest(path) != m["sha256"][name]:
            raise ValueError("Installed database or format policy changed")


def activate(folder, state, edge, mount, rollback=False):
    check_installed(folder)
    old = ROOT / str(state["current"]) if state else None
    try:
        compose(
            folder, "up", "-d", "--pull", "never", "--wait", "--wait-timeout", "450"
        )
        versions = json.loads(
            compose(
                folder,
                "exec",
                "-T",
                "worker",
                "python3",
                "-B",
                "-c",
                "import json;from database import verify;print(json.dumps(verify()))",
            )
        )
        if not rollback and any(
            versions[k] < v for k, v in state.get("highest", {}).items()
        ):
            raise ValueError("Database downgrade refused")
        network(folder, edge)
        compose(
            folder,
            "exec",
            "-T",
            "scanner",
            "python3",
            "-B",
            "probe.py",
            "spark-scan-" + folder.name,
        )
        m = json.loads((folder / "manifest.json").read_text())
        record = dict(
            current=m["version"],
            previous=state.get("current"),
            image=m["image"],
            versions=versions,
            highest=state["highest"] if rollback else versions,
            floor=max(m["version"], state.get("floor", 0)),
        )
        publish(folder, mount)
        atomic(ROOT / "state.json", json.dumps(record))
    except Exception:
        if old:
            try:
                publish(old, mount)
            except (OSError, ValueError, subprocess.SubprocessError):
                (mount / "main/scanner.json").unlink(missing_ok=True)
                print("Previous scanner trust could not be restored", file=sys.stderr)
        else:
            (mount / "main/scanner.json").unlink(missing_ok=True)
        try:
            stop(folder, edge)
        except subprocess.CalledProcessError:
            print("Scanner cleanup requires review", file=sys.stderr)
            raise
        if not rollback:
            shutil.rmtree(folder)
        raise
    if old:
        stop(old, edge)
    print("Scanner active", folder.name, versions)


def main(action, edge, mount, source):
    os.umask(0o077)
    ROOT.mkdir(mode=0o700, exist_ok=True)
    with (ROOT / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = ROOT / "state.json"
        state = json.loads(path.read_text()) if path.exists() else {}
        if action in ("install", "update", "database"):
            if (action == "install") == bool(state):
                raise ValueError("Use install only for a new service")
            activate(install(source, state, action == "database"), state, edge, mount)
        elif action == "rollback" and state.get("previous"):
            activate(ROOT / str(state["previous"]), state, edge, mount, True)
        elif action in ("health", "reconcile") and state:
            folder = ROOT / str(state["current"])
            if action == "health":
                check_installed(folder)
                compose(folder, "exec", "-T", "scanner", "python3", "-B", "probe.py")
                print(
                    "Scanner TLS, sandbox, engine and signatures OK", state["versions"]
                )
            network(folder, edge)
            publish(folder, mount)
        else:
            raise ValueError("Scanner release unavailable")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4]))
