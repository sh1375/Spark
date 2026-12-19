"""Read-only integrity check for a Spark portable backup v1 inner ZIP.

Does not extract payloads, verify their semantics, or authorize a restore.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
import zipfile
import zlib


MANIFEST = "manifest.json"
MANIFEST_LIMIT = 64 * 1024
PAYLOADS = {"database.dump", "storage.tar", "runtime.tar"}
SCHEMA = "spark-portable-backup/v1"
CHUNK = 1024 * 1024


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate manifest field: {key}")
        result[key] = value
    return result


def _regular_entry(item):
    mode = stat.S_IFMT(item.external_attr >> 16)
    return (
        not item.is_dir()
        and item.orig_filename == item.filename
        and mode in (0, stat.S_IFREG)
        and item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
        and not item.flag_bits & 1
    )


def inspect_backup(archive, max_bytes):
    """Validate metadata and bytes without extracting or changing the archive."""
    if type(max_bytes) is not int or max_bytes <= 0:
        raise ValueError("max_bytes must be a positive integer")
    with zipfile.ZipFile(archive) as source:
        entries = source.infolist()
        by_name = {item.filename: item for item in entries}
        if len(entries) != len(PAYLOADS) + 1 or by_name.keys() != PAYLOADS | {MANIFEST}:
            raise ValueError("unexpected, missing, or duplicate ZIP entries")
        if not all(_regular_entry(item) for item in entries):
            raise ValueError("unsupported ZIP entry type, compression or encryption")
        if by_name[MANIFEST].file_size > MANIFEST_LIMIT:
            raise ValueError("manifest is too large")
        with source.open(MANIFEST) as manifest_file:
            raw = manifest_file.read(MANIFEST_LIMIT + 1)
        if len(raw) > MANIFEST_LIMIT:
            raise ValueError("manifest is too large")
        manifest = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_pairs)
        if not isinstance(manifest, dict) or set(manifest) != {"schema", "snapshot_id", "spark_commit", "files"}:
            raise ValueError("invalid backup manifest fields")
        if manifest["schema"] != SCHEMA:
            raise ValueError("unsupported backup schema")
        if not isinstance(manifest["snapshot_id"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", manifest["snapshot_id"]):
            raise ValueError("invalid snapshot identifier")
        if not isinstance(manifest["spark_commit"], str) or not re.fullmatch(r"[0-9a-f]{40}", manifest["spark_commit"]):
            raise ValueError("invalid Spark commit")
        files = manifest["files"]
        if not isinstance(files, dict) or files.keys() != PAYLOADS:
            raise ValueError("manifest does not list exactly the required payloads")
        total = 0
        for name, metadata in files.items():
            if not isinstance(metadata, dict) or set(metadata) != {"bytes", "sha256"}:
                raise ValueError(f"invalid metadata for {name}")
            size, digest = metadata["bytes"], metadata["sha256"]
            if type(size) is not int or size <= 0 or by_name[name].file_size != size:
                raise ValueError(f"size mismatch for {name}")
            if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                raise ValueError(f"invalid checksum for {name}")
            total += size
        if total > max_bytes:
            raise ValueError("payload exceeds the configured size ceiling")
        for name, metadata in files.items():
            checksum, seen = hashlib.sha256(), 0
            with source.open(by_name[name]) as payload:
                while data := payload.read(CHUNK):
                    seen += len(data)
                    if seen > metadata["bytes"]:
                        raise ValueError(f"size overrun for {name}")
                    checksum.update(data)
            if seen != metadata["bytes"] or checksum.hexdigest() != metadata["sha256"]:
                raise ValueError(f"integrity check failed for {name}")
        return {"schema": SCHEMA, "snapshot_id": manifest["snapshot_id"],
                "spark_commit": manifest["spark_commit"], "payload_bytes": total,
                "integrity": "verified", "restore_ready": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--max-bytes", type=int, required=True, help="maximum uncompressed payload bytes to inspect")
    args = parser.parse_args()
    try:
        result = inspect_backup(args.archive, args.max_bytes)
    except (OSError, ValueError, RuntimeError, NotImplementedError, zipfile.BadZipFile, zlib.error) as exc:
        parser.exit(1, f"Backup preflight failed: {exc}\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
