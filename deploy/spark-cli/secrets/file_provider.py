from __future__ import annotations

import fcntl
import os
import stat
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable

from .models import SecretState

_MAX_STORE_BYTES = 1024 * 1024
_LOCK_TIMEOUT_SECONDS = 30


class FileSecretProvider:
    """Linux-only local secret storage. Access through a verified directory
    descriptor; never follow a secret or lock symlink or use a predictable temp.
    Existing values are read only after ownership and mode checks.
    """
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    @staticmethod
    def _check(info: os.stat_result, mode: int, directory: bool = False) -> None:
        if (not stat.S_ISDIR(info.st_mode) if directory else not stat.S_ISREG(info.st_mode)) or stat.S_IMODE(info.st_mode) != mode:
            raise PermissionError("secret storage type or permissions invalid")
        if info.st_uid != os.geteuid() or (os.geteuid() == 0 and info.st_gid != 0):
            raise PermissionError("secret storage ownership invalid")
        if not directory and info.st_nlink != 1:
            raise PermissionError("secret storage has unexpected links")

    @contextmanager
    def _directory(self, create: bool = False):
        if create:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            fd = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        except FileNotFoundError:
            if create:
                raise
            yield None
            return
        try:
            self._check(os.fstat(fd), 0o700, True)
            yield fd
        finally:
            os.close(fd)

    def _read_at(self, directory: int | None) -> dict[str, str]:
        if directory is None:
            return {}
        try:
            fd = os.open(self.path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, dir_fd=directory)
        except FileNotFoundError:
            return {}
        try:
            info = os.fstat(fd)
            self._check(info, 0o600)
            if info.st_size > _MAX_STORE_BYTES:
                raise ValueError("secret storage exceeds size limit")
            with os.fdopen(fd, "rb") as handle:
                fd = -1
                raw = handle.read(_MAX_STORE_BYTES + 1)
            if len(raw) > _MAX_STORE_BYTES:
                raise ValueError("secret storage exceeds size limit")
            raw_text = raw.decode("utf-8")
        finally:
            if fd >= 0:
                os.close(fd)
        values: dict[str, str] = {}
        for raw in raw_text.splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value
        return values

    def _read(self) -> dict[str, str]:
        with self._directory() as directory:
            return self._read_at(directory)

    @contextmanager
    def _locked(self, directory: int):
        lock = os.open("." + self.path.name + ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, 0o600, dir_fd=directory)
        try:
            self._check(os.fstat(lock), 0o600)
            deadline = time.monotonic() + _LOCK_TIMEOUT_SECONDS
            while True:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("secret storage lock unavailable")
                    time.sleep(0.1)
            yield
        finally:
            os.close(lock)

    @staticmethod
    def _validate(key: str, value: str) -> None:
        if not key or "=" in key or "\n" in key or "\r" in key:
            raise ValueError("invalid secret key")
        if not value or "\n" in value or "\r" in value:
            raise ValueError("invalid secret value")

    def _write_at(self, directory: int, values: dict[str, str]) -> None:
        if sum(len(f"{key}={value}\n".encode("utf-8")) for key, value in values.items()) > _MAX_STORE_BYTES:
            raise ValueError("secret storage exceeds size limit")
        name = "." + self.path.name + "." + os.urandom(16).hex() + ".tmp"
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=directory)
        try:
            self._check(os.fstat(fd), 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                fd = -1
                for key in sorted(values):
                    handle.write(f"{key}={values[key]}\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(name, self.path.name, src_dir_fd=directory, dst_dir_fd=directory)
            os.fsync(directory)
        finally:
            if fd >= 0:
                os.close(fd)
            try:
                os.unlink(name, dir_fd=directory)
            except FileNotFoundError:
                pass

    def exists(self, key: str) -> bool:
        return bool(self._read().get(key))

    def get(self, key: str) -> str:
        value = self._read().get(key)
        if not value:
            raise KeyError(key)
        return value

    def set(self, key: str, value: str) -> None:
        self._validate(key, value)
        with self._directory(create=True) as directory:
            with self._locked(directory):
                values = self._read_at(directory)
                values[key] = value
                self._write_at(directory, values)

    def ensure(self, key: str, generator: Callable[[], str]) -> str:
        with self._directory(create=True) as directory:
            with self._locked(directory):
                values = self._read_at(directory)
                if values.get(key):
                    return values[key]
                value = generator()
                self._validate(key, value)
                values[key] = value
                self._write_at(directory, values)
                return value

    def inspect(self, key: str) -> SecretState:
        try:
            value = self._read().get(key)
        except (PermissionError, KeyError, OSError, ValueError):
            return SecretState.INVALID
        return SecretState.PRESENT if value else SecretState.MISSING

    def validate_storage(self) -> None:
        self._read()
