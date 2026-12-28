#!/usr/bin/env python3
"""Interrupt a disposable Recolo writer, then independently verify the same vault.

This is a portable integration test. Only the macOS harness checks the APFS
prerequisite. Keep the scratch files for inspection, including on failure.
"""
import argparse
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time


def check_database(path, acknowledged):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        result = db.execute("PRAGMA integrity_check").fetchall()
        if result != [("ok",)]:
            raise RuntimeError(f"{path}: integrity_check failed: {result}")
        if db.execute("PRAGMA journal_mode").fetchone() != ("wal",):
            raise RuntimeError(f"{path}: expected a WAL vault")
        if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise RuntimeError(f"{path}: broken foreign key")
        rows = db.execute(
            "SELECT event_uid, rating, duration_ms FROM review_events ORDER BY hlc_ms, hlc_counter"
        ).fetchall()
        # The writer acknowledges each commit before starting the next one.
        # SIGKILL can leave one extra committed row awaiting its acknowledgement.
        if len(rows) not in (acknowledged, acknowledged + 1) or rows != [
            (f"drill-{i}", 1 if i % 3 == 0 else 3, 1500) for i in range(len(rows))
        ]:
            raise RuntimeError(f"{path}: unexpected commits ({acknowledged} acknowledged, {len(rows)} present)")
        return len(rows)


def interrupt(binary, root, threshold, delay):
    log = root.with_suffix(".log")
    with log.open("xb") as output, subprocess.Popen(
        [binary, "--drill-write", root], stdout=output, stderr=subprocess.STDOUT
    ) as writer:
        try:
            deadline = time.monotonic() + 60
            while writer.poll() is None:
                if f"committed={threshold}\n".encode() in log.read_bytes():
                    time.sleep(delay)
                    writer.kill()
                    break
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"Writer did not reach commit {threshold}. See {log}")
                time.sleep(0.005)
            if writer.wait(timeout=10) != -signal.SIGKILL:
                raise RuntimeError(f"Writer exited without SIGKILL. See {log}")
        finally:
            if writer.poll() is None:
                writer.kill()
    commits = [int(n) for n in re.findall(rb"^committed=(\d+)\n", log.read_bytes(), re.MULTILINE)]
    if len(commits) < threshold or commits != list(range(1, len(commits) + 1)):
        raise RuntimeError(f"Missing or out-of-order acknowledgements in {log}")
    return len(commits)


def interrupt_copy(binary, root, operation, destination, size):
    previous = set(root.glob(".recolo-stage-*"))
    log = root / (operation + ".log")
    with log.open("xb") as output, subprocess.Popen(
        [binary, operation, root], stdout=output, stderr=subprocess.STDOUT
    ) as child:
        partial = 0
        try:
            deadline = time.monotonic() + 90
            while child.poll() is None:
                for stage in set(root.glob(".recolo-stage-*")) - previous:
                    try:
                        partial = (stage / "media" / "音频" / "probe.bin").stat().st_size
                    except FileNotFoundError:
                        continue
                    if 0 < partial < size:
                        child.kill()
                        break
                if 0 < partial < size:
                    break
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"Did not observe a partial copy. See {log}")
                time.sleep(0.001)
            if child.wait(timeout=10) != -signal.SIGKILL or not 0 < partial < size:
                raise RuntimeError(f"Did not interrupt a live copy. See {log}")
        finally:
            if child.poll() is None:
                child.kill()
    if destination.exists():
        raise RuntimeError(f"Partial archive was published at {destination}")
    print(f"SIGKILL {operation} after {partial}/{size} bytes, destination absent", flush=True)


def check_archive(binary, root, acknowledged, events):
    source = root / "vault"
    backup = root / "backup"
    restored = root / "restored"
    rel = Path("media", "音频", "probe.bin")
    (source / rel).parent.mkdir(parents=True)
    payload = bytes(range(256)) * 65536
    (source / rel).write_bytes(payload)
    digest = sha256(payload).hexdigest()

    def run(operation, expected):
        result = subprocess.run([binary, operation, root], timeout=120, capture_output=True, text=True)
        if result.returncode != expected:
            raise RuntimeError(f"Unexpected {operation} exit {result.returncode}: {result.stderr}")
        if expected == 0 and result.stdout.strip() != f"files=1 bytes={len(payload)} events={events}":
            raise RuntimeError(f"Incorrect archive report: {result.stdout!r}")

    # Reject a directory link before publishing, including on a real filesystem.
    link = source / "media" / "outside"
    link.symlink_to(root, target_is_directory=True)
    run("--drill-backup", 1)
    link.unlink()
    if backup.exists() or list(root.glob(".recolo-stage-*")):
        raise RuntimeError("Link failure left a published or staged backup")
    interrupt_copy(binary, root, "--drill-backup", backup, len(payload))
    run("--drill-backup", 0)
    index = (backup / "backup.json").read_bytes()
    if json.loads(index)["media"] != [{"path": rel.as_posix(), "bytes": len(payload), "sha256": digest}]:
        raise RuntimeError("Mismatch between the media inventory and independent SHA-256")
    run("--drill-backup", 1)  # Never replace a previous backup.
    interrupt_copy(binary, root, "--drill-restore", restored, len(payload))
    run("--drill-restore", 0)
    run("--drill-restore", 1)
    if (backup / "backup.json").read_bytes() != index:
        raise RuntimeError("Backup index changed across restore or retry")
    for folder in (source, backup, restored):
        if (folder / rel).read_bytes() != payload:
            raise RuntimeError(f"Unexpected media bytes under {folder}")
    for folder in (source, restored):
        if check_database(folder / "recolo.sqlite3", acknowledged) != events:
            raise RuntimeError(f"Incorrect restored review count in {folder}")
    print("Full media retry, no overwrite, SHA-256, source and restored SQLite checks passed", flush=True)


def unusual_media(directory, kind):
    """Construct one invalid tree in this test's private directory."""
    if kind in ("dangling-root", "linked-root"):
        directory.symlink_to(directory.parent if kind == "linked-root" else "absent")
        return
    directory.mkdir()
    (directory / "sample").write_text("visible")
    if kind == "file-link":
        (directory / "alias").symlink_to("sample")
    elif kind == "directory-link":
        (directory / "loop").symlink_to(".")
    elif kind == "fifo":
        os.mkfifo(directory / "pipe")
    elif kind == "case":
        (directory / "Sample").write_text("different")
    elif kind == "normalization":
        (directory / "café").write_text("one")
        (directory / "cafe\u0301").write_text("two")
    elif kind == "control":
        (directory / "bad\nname").touch()
    elif kind == "colon":
        (directory / "bad:name").touch()
    elif kind == "invalid-utf8":
        with open(os.fsencode(directory) + b"/bad\xff", "xb"):
            pass
    else:
        raise ValueError(kind)


def damage_copy(folder, kind):
    index = folder / "backup.json"
    data = json.loads(index.read_bytes())
    item = data["media"][0]
    target = folder / item["path"]
    if kind == "version":
        data["version"] += 1
    elif kind == "missing-record":
        data["records"].pop(0)
    elif kind == "size":
        item["bytes"] += 1
    elif kind == "hash":
        item["sha256"] = "f" * 64
    elif kind == "media-duplicate":
        data["media"].append(item)
    elif kind == "record-duplicate":
        data["records"].append(data["records"][0])
    elif kind in ("record-link", "media-link", "folder-link"):
        link = {"record-link": folder / "records/snapshot.json", "media-link": target,
                "folder-link": folder / "media"}[kind]
        # A link to the exact bytes must still be rejected, even if the hash matches.
        original = folder.parent / "outside"
        link.rename(original)
        link.symlink_to(original)
    elif kind == "missing":
        target.unlink()
    elif kind == "extra":
        (folder / "media/unlisted").write_text("other")
    elif kind == "altered":
        target.write_text("modified")
    elif kind == "markdown":
        rel = next(f["path"] for f in data["records"] if f["path"].endswith(".md"))
        (folder / "records" / rel).write_text("modified")
    elif kind == "bad-index":
        index.write_text('{"format":')
        return
    elif kind == "absent-index":
        index.unlink()
        return
    else:
        raise ValueError(kind)
    index.write_text(json.dumps(data, ensure_ascii=False))


def check_media(binary, seed, acknowledged, events):
    """Run portable media cases on APFS too. Some invalid names only coexist on Linux."""
    def new_case(label):
        case = Path(tempfile.mkdtemp(prefix=label + "-", dir=seed.parent))
        vault = case / "vault"
        vault.mkdir()
        shutil.copyfile(seed / "recolo-drill-v1", vault / "recolo-drill-v1")
        # Snapshot the reconciled synthetic database including any remaining WAL.
        with closing(sqlite3.connect((seed / "recolo.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
            with closing(sqlite3.connect(vault / "recolo.sqlite3")) as dest:
                db.backup(dest)
        return case

    def run(root, operation, valid):
        result = subprocess.run([binary, "--drill-" + operation, root], timeout=30,
                                capture_output=True, text=True)
        dest = root / ("backup" if operation == "backup" else "restored")
        if (result.returncode != (0 if valid else 1) or dest.exists() != valid
                or list(root.glob(".recolo-stage-*"))):
            raise RuntimeError(f"Unexpected {operation} result in {root}: {result}")

    invalid = ("dangling-root", "linked-root", "file-link", "directory-link", "fifo", "control", "colon")
    if sys.platform == "linux":
        invalid += ("case", "normalization", "invalid-utf8")
    for kind in invalid:
        root = new_case(kind)
        unusual_media(root / "vault/media", kind)
        run(root, "backup", False)

    valid = new_case("roundtrip")
    source = valid / "vault/media"
    for i in range(113):
        target = source / "nested" / ("cafe\u0301" if i % 2 else "多媒体") / f"{i:03}.bin"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(bytes(range(i)) * 13)
    (source / "manifest.json").write_text("an actual asset")
    (source / ".hidden").touch()
    (source / "nested/asset.JPEG").write_bytes(bytes(range(256)) * 8193)
    run(valid, "backup", True)
    backup = valid / "backup"
    index = json.loads((backup / "backup.json").read_bytes())
    for group, directory in (("records", backup / "records"), ("media", backup)):
        for item in index[group]:
            data = (directory / item["path"]).read_bytes()
            if len(data) != item["bytes"] or sha256(data).hexdigest() != item["sha256"]:
                raise RuntimeError(f"Incorrect manifest entry {item['path']}")

    failures = ("version", "missing-record", "size", "hash", "media-duplicate", "record-duplicate",
                "record-link", "media-link", "folder-link", "missing", "extra", "altered", "markdown",
                "bad-index", "absent-index")
    for kind in failures:
        root = new_case(kind)
        damage_copy(shutil.copytree(backup, root / "backup"), kind)
        run(root, "restore", False)
    run(valid, "restore", True)

    def contents(directory):
        return {f.relative_to(directory): f.read_bytes() for f in directory.rglob("*") if f.is_file()}

    original = contents(source)
    if len(index["media"]) != len(original) or any(
        contents(directory / "media") != original for directory in (backup, valid / "restored")
    ):
        raise RuntimeError(f"File names or bytes changed in {valid}")
    if check_database(valid / "restored/recolo.sqlite3", acknowledged) != events:
        raise RuntimeError(f"Review history changed in {valid}")
    print(f"{sys.platform.capitalize()} media: {len(original)} files verified, {len(invalid)} invalid sources and "
          f"{len(failures)} damaged backups rejected", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    binary = args.binary.resolve(strict=True)
    for threshold, delay in [(2, 0), (3, 0.003), (4, 0.009), (7, 0.016), (8, 0.025)]:
        case = Path(tempfile.mkdtemp(prefix="drill-", dir=args.output.resolve()))
        root = case / "vault"
        root.mkdir()
        print(f"Vault {root}", flush=True)
        acknowledged = interrupt(binary, root, threshold, delay)
        path = root / "recolo.sqlite3"
        before = check_database(path, acknowledged)
        result = subprocess.run([binary, "--drill-check", root], check=True, timeout=120,
                                stdout=subprocess.PIPE, text=True)
        if not re.fullmatch(rf"verified={before} slots=[1-9][0-9]* action=.+\n", result.stdout):
            raise RuntimeError(f"Unexpected recovery result: {result.stdout!r}")
        if check_database(path, acknowledged) != before:
            raise RuntimeError("Review count changed during recovery")
        print(f"SIGKILL acknowledged={acknowledged} integrity_check=ok {result.stdout.strip()}", flush=True)
        if threshold == 2:
            check_archive(binary, case, acknowledged, before)
            if sys.platform in ("linux", "darwin"):
                check_media(binary, root, acknowledged, before)


if __name__ == "__main__":
    main()
