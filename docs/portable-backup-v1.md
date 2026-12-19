# Spark Manager portable backup v1 — integrity preflight

This is the read-only validation component of CHG-002. It is not a backup producer, a restore action, or a claim that existing manual SQL backups contain Storage files. No menu entry is enabled.

## Inner archive layout

The root contains exactly `manifest.json`, `database.dump`, `storage.tar`, and `runtime.tar`. The UTF-8 manifest uses schema `spark-portable-backup/v1`, a snapshot identifier, the exact 40-character Spark commit, and a `files` object mapping each payload to its uncompressed byte count and SHA-256 digest.

Keep the portable artifact under authenticated encryption with keys managed outside the repository. Validate the decrypted inner ZIP only on approved protected storage. Checksums inside a ZIP detect corruption, not provenance or tampering by someone who can replace both payload and manifest. Do not copy real data or credentials to GitHub.

```sh
python3 deploy/spark-cli/portable_backup_preflight.py /protected/spark-inner.zip --max-bytes 10737418240
```

The command streams payload hashes without extraction and always reports `restore_ready: false`. The byte ceiling bounds the check, not the eventual disk space needed to unpack or restore.

## Before enabling Backup or Restore

- Identify the actual Storage backend. Establish a write-quiescence or storage-native consistency procedure spanning PostgreSQL and the corresponding object data. Confirm with synthetic concurrent writes and reconcile object identifiers against the backed-up database; an online database dump plus an unrelated Storage copy is not one snapshot.
- Pin and record the components needed for an offline rebuild, verify the approved packaging and cryptographic authenticity policy, and validate database/runtime version compatibility, protected free disk space, and safe inner archive extraction independently of this preflight.
- Restore first to an isolated fresh target. Require explicit operator approval and a tested recovery point before offering writes to any existing deployment. Verify database and object parity, startup and rollback before marking CHG-002 complete.
