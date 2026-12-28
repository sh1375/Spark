#!/usr/bin/env python3
"""Root-owned lifecycle for the reviewed Realtime TLS Compose profile.

This entrypoint only orchestrates the two Realtime services. It never writes
firewall rules itself, bypasses attestation, pulls images, or changes the
gateway/Storage/DB configuration.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

from realtime_tls_preflight import check as verify_profile
from realtime_tls_attest import attest, owner_state, verify_nft, ROOT

SERVICES = ("realtime", "realtime-tls")

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def command(args, timeout=120):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, timeout=timeout)
    require(result.returncode == 0, "required command failed: " + args[0])
    return result.stdout.strip()

def private_file(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
            "configuration must be a root-controlled regular file")

class Lifecycle:
    def __init__(self, runtime, guard):
        require(os.geteuid() == 0, "root host service required")
        self.runtime = Path(runtime)
        require(self.runtime.is_absolute() and self.runtime.resolve() == self.runtime,
                "canonical absolute runtime path required")
        require(self.runtime.stat().st_uid == 0 and not self.runtime.stat().st_mode & 0o022,
                "runtime directory is not root-controlled")
        compose, env = self.runtime / "docker-compose.yml", self.runtime / ".env"
        private_file(compose)
        private_file(env)
        self.cli = ["docker", "compose", "--project-directory", str(self.runtime),
                    "--env-file", str(env), "-f", str(compose)]
        self.config = json.loads(command(self.cli + ["config", "--format", "json"]))
        verify_profile(self.config)
        self.project = self.config["name"]
        self.guard = guard
        require(not guard or re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}", guard),
                "invalid existing guard name")
        for svc in SERVICES:
            image = self.config["services"][svc]["image"]
            require(command(["docker", "image", "inspect", "--format", "{{.Id}}", image]),
                    "reviewed local image is missing")
        self.lock_path = self.runtime / ".spark-realtime-lifecycle.lock"

    def id(self, service):
        result = command(self.cli + ["ps", "-a", "-q", service])
        if not result:
            return None
        require(re.fullmatch(r"[a-f0-9]{64}", result), "ambiguous service container")
        return result

    def state(self, service):
        container = self.id(service)
        if container is None:
            return "", ""
        info = command(["docker", "inspect", "--format",
                        "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
                        container]).split()
        return info[0], info[1] if len(info) > 1 else ""

    def wait(self, service, *, healthy=False, seconds=100):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            status, health = self.state(service)
            if status == "running" and (not healthy or health == "healthy"):
                return self.id(service)
            if service in SERVICES and status in ("exited", "dead"):
                raise RuntimeError(service + " exited before readiness")
            time.sleep(2)
        raise RuntimeError(service + " did not become ready")

    def guard_ready(self, seconds=0):
        if not self.guard:
            return
        end = time.monotonic() + seconds
        while True:
            try:
                if command(["docker", "inspect", "--format", "{{.State.Status}}", self.guard]) == "running":
                    return
            except RuntimeError:
                pass
            require(time.monotonic() < end, "existing application Realtime guard is not running")
            time.sleep(2)

    def stop(self):
        for service in SERVICES:
            if self.state(service)[0] == "running":
                command(self.cli + ["stop", service])
        print("REALTIME_TLS_STOPPED", flush=True)

    def verify_running(self):
        owner = self.id("realtime-tls")
        native = self.id("realtime")
        require(owner and native, "Realtime owner or native container missing")
        pid = owner_state(owner, self.project)
        work = ROOT / self.project
        ns = Path(f"/proc/{pid}/ns/net")
        actual = ns.stat()
        pin = work / "pins" / str(actual.st_ino)
        require(command(["mountpoint", "-q", str(pin)]) == "", "namespace pin missing")
        pinned = pin.stat()
        require((actual.st_dev, actual.st_ino) == (pinned.st_dev, pinned.st_ino),
                "namespace pin no longer matches the owner")
        marker = work / "attestation" / "ready"
        private_file(marker)
        boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        require(marker.read_text() == f"{boot} net:[{actual.st_ino}]\n",
                "attestation belongs to a different namespace or boot")
        network = command(["docker", "inspect", "--format", "{{.HostConfig.NetworkMode}}", native])
        require(network.startswith("container:"), "native Realtime is not using the TLS owner namespace")
        target = command(["docker", "inspect", "--format", "{{.Id}}", network.split(":", 1)[1]])
        require(target == owner, "native Realtime joined a different owner")
        verify_nft(pin)
        self.guard_ready()

    def start(self):
        if self.state("realtime")[0] == "running":
            try:
                self.verify_running()
                self.wait("realtime", healthy=True)
                print("REALTIME_TLS_ALREADY_READY", flush=True)
                return
            except Exception:
                # An existing native process is never trusted with a stale marker.
                command(self.cli + ["stop", "realtime"])
                raise
        self.wait("db", healthy=True, seconds=120)
        self.guard_ready(seconds=60)
        try:
            if self.state("realtime-tls")[0] != "running":
                command(self.cli + ["up", "-d", "--no-deps", "--pull", "never",
                                    "--no-build", "realtime-tls"])
            owner = self.wait("realtime-tls")
            # The attestation helper enforces that native Realtime is stopped.
            attest(owner, self.project)
            command(self.cli + ["up", "-d", "--no-deps", "--pull", "never",
                                "--no-build", "realtime"])
            self.wait("realtime", healthy=True)
            self.verify_running()
            print("REALTIME_TLS_READY", flush=True)
        except Exception:
            if self.state("realtime")[0] == "running":
                command(self.cli + ["stop", "realtime"])
            raise

    def execute(self, action):
        fd = os.open(self.lock_path, os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
        with os.fdopen(fd, "r+") as lock:
            st = os.fstat(lock.fileno())
            require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o077,
                    "invalid lifecycle lock")
            fcntl.flock(lock, fcntl.LOCK_EX)
            if action == "stop":
                self.stop()
            elif action == "restart":
                self.stop()
                self.start()
            else:
                self.start()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", required=True)
    parser.add_argument("--guard", default="")
    parser.add_argument("action", choices=("start", "stop", "restart"))
    args = parser.parse_args()
    try:
        Lifecycle(args.runtime, args.guard).execute(args.action)
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError,
            subprocess.SubprocessError) as error:
        # Never emit effective Compose JSON, environment values or Docker stderr.
        message = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        print("REALTIME_TLS_LIFECYCLE_REFUSED: " + message, file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
