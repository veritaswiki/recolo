#!/usr/bin/env python3
"""Interrupt a disposable Recolo writer, then independently verify the same vault.

This is a portable integration test. Only the macOS harness checks the APFS
prerequisite. Keep the scratch files for inspection, including on failure.
"""
import argparse
from contextlib import closing
from pathlib import Path
import re
import signal
import sqlite3
import subprocess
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    binary = args.binary.resolve(strict=True)
    for threshold, delay in [(2, 0), (3, 0.003), (4, 0.009), (7, 0.016), (8, 0.025)]:
        root = Path(tempfile.mkdtemp(prefix="drill-", dir=args.output.resolve()))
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


if __name__ == "__main__":
    main()
