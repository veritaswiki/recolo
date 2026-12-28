"""Exercise a real desktop commit and undo under different system time zones."""

import argparse
from datetime import datetime, timedelta
import os
from pathlib import Path
import re
import subprocess
from zoneinfo import ZoneInfo


def check_zone(executable, name):
    zone = ZoneInfo(name)
    before = datetime.now(zone)
    result = subprocess.run(
        [executable, "--smoke"],
        env={**os.environ, "TZ": name},
        check=True, text=True, stdout=subprocess.PIPE, timeout=120,
    )
    after = datetime.now(zone)
    values = re.findall(
        r"^study_day=(-?\d+) offset_seconds=(-?\d+) zone_available=true$",
        result.stdout, re.MULTILINE,
    )
    if len(values) != 1:
        raise RuntimeError(f"{name} missing a single local study day in {result.stdout!r}")
    day, offset = map(int, values[0])
    # Each smoke starts a fresh vault. Allow the real 04:00 boundary or
    # an offset transition to occur between opening it and submitting Good.
    offsets = {int(t.utcoffset().total_seconds()) for t in (before, after)}
    start, end = ((t - timedelta(hours=4)).date() for t in (before, after))
    if offset not in offsets or day not in {0, (end - start).days}:
        raise RuntimeError(
            f"{name} got day {day}, offset {offset}, expected day 0 or "
            f"{(end - start).days}, offset in {offsets}"
        )
    print(f"{name} study_day={day} offset_seconds={offset} ok", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    executable = parser.parse_args().executable.resolve(strict=True)
    for name in ("UTC", "America/Los_Angeles", "Asia/Kathmandu", "Asia/Shanghai"):
        check_zone(executable, name)


if __name__ == "__main__":
    main()
