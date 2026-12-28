#!/usr/bin/env python3
"""Run the pinned Recolo QA build on a confirmed physical Mac. See docs/GROK-MAC-ACCEPTANCE.md."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import subprocess
import sys
import zipfile


ROOT = Path(__file__).resolve().parents[1]
VERSION = "0.5.2-qa2"
TEST_COUNT = 173  # Both full suites at this candidate. A change needs investigation.
EXCLUDE_ENV = {
    "APPLE_DEVELOPER_ID", "APPLE_NOTARY_PROFILE", "APPLE_ID", "APPLE_TEAM_ID",
    "APPLE_APP_PASSWORD", "RECOLO_OPT_FLAGS", "TZ",
}


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, stderr=subprocess.DEVNULL, timeout=20)


def query(*args):
    try:
        return output(*args).decode().strip()
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return ""


def check_revision(expected):
    actual = output("git", "rev-parse", "HEAD").decode().strip()
    if not re.fullmatch("[a-f0-9]{40}", expected) or expected != actual:
        raise ValueError(f"expected the supplied full commit ID, got HEAD={actual}")
    if output("git", "status", "--porcelain", "--untracked-files=all"):
        raise ValueError("checkout is not clean, use a fresh isolated clone")


def apfs():
    # Keep the volume name, UUID, mount path and other disk details out of the receipt.
    try:
        device = output("df", "-P", ROOT).splitlines()[1].split()[0].decode()
        info = plistlib.loads(output("diskutil", "info", "-plist", device))
    except (IndexError, OSError, ValueError, plistlib.InvalidFileException, subprocess.SubprocessError):
        return False
    return (str(info.get("FilesystemType", "")).lower() == "apfs"
            and str(info.get("BusProtocol", "")).lower() != "disk image")


def probe():
    host = {"system": platform.system(), "arch": platform.machine(), "python": platform.python_version()}
    if host["system"] != "Darwin":
        return host, ["Linux Orb" if host["system"] == "Linux" else host["system"]]
    host.update(
        macos=query("sw_vers", "-productVersion"), build=query("sw_vers", "-buildVersion"),
        model=query("sysctl", "-n", "hw.model"), chip=query("sysctl", "-n", "machdep.cpu.brand_string"),
        translated=query("sysctl", "-n", "sysctl.proc_translated") or "unknown",
        hypervisor=query("sysctl", "-n", "kern.hv_vmm_present") or "unknown",
        apfs=apfs(), blood=query("blood", "--version"),
    )
    reasons = []
    if host["arch"] != "arm64" or host["translated"] == "1" or not host["chip"].startswith("Apple "):
        reasons.append("native Apple Silicon required")
    if not host["model"] or "virtual" in host["model"].lower() or host["hypervisor"] == "1":
        reasons.append("unknown hardware or VM detected")
    major = host["macos"].split(".")[0]
    if not major.isdigit() or int(major) < 15:
        reasons.append("macOS 15+ required")
    if not host["apfs"]:
        reasons.append("APFS not verified")
    # The native ABI test owns this fixed scratch path and deletes it on exit.
    if os.path.lexists("/tmp/recolo-platform-test-vault"):
        reasons.append("platform test scratch path already occupied")
    if not host["blood"] or not query("xcode-select", "-p") or not query("clang", "--version"):
        reasons.append("Blood and Xcode/CLT required")
    try:
        import sqlite3
        from zoneinfo import ZoneInfo
        host["sqlite"] = sqlite3.sqlite_version
        for zone in ("UTC", "America/Los_Angeles", "Asia/Kathmandu", "Asia/Shanghai"):
            ZoneInfo(zone)
    except (ImportError, KeyError):
        reasons.append("Python 3.9+ with sqlite3, zoneinfo and time zone data required")
    return host, reasons


def full_suite(log):
    if not log.is_file():
        return False
    lines = log.read_text(errors="replace").strip().splitlines()
    if not lines or not lines[-1].startswith("ok "):
        return False
    numbers = dict(re.findall(r"\b(\w+)=(\d+)(?=\s|$)", lines[-1]))
    expected = {"picked": TEST_COUNT, "executed": TEST_COUNT, "passed": TEST_COUNT,
                "failed": 0, "skipped": 0, "refused": 0}
    return all(numbers.get(k) == str(v) for k, v in expected.items())


def test_environment():
    clean = {k: v for k, v in os.environ.items() if k not in EXCLUDE_ENV}
    clean.update(BLOOD_NO_VERDICT_CACHE="1", PYTHONDONTWRITEBYTECODE="1")
    return clean


def file_digest(path):
    digest = sha256()
    with path.open("rb") as data:
        for chunk in iter(lambda: data.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run(out, pin, host):
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    auto, package = out / "auto", out / "package"
    (out / "share").mkdir()
    form = (ROOT / "docs/MAC-ACCEPTANCE-RESULT.md").read_text()
    (out / "share/REPORT.md").write_text(form.replace("@PIN@", pin))
    receipt = {"revision": pin, "start_utc": utc(), "host": host, "operator_confirmed_physical": True,
               "steps": {}, "manual_signoff": "outside this script"}

    def record():
        (out / "run.json").write_text(json.dumps(receipt, indent=2) + "\n")

    def step(name, *args, cwd=ROOT):
        print(f"[{utc()}] {name}", flush=True)
        with (out / (name + ".log")).open("xb") as log:
            try:
                rc = subprocess.run(args, cwd=cwd, env=test_environment(), stdout=log,
                                    stderr=subprocess.STDOUT).returncode
            except OSError as error:
                log.write(str(error).encode())
                rc = 127
        receipt["steps"][name] = rc
        print(f"  exit {rc} ({name}.log)", flush=True)
        record()
        return rc == 0

    record()
    step("layer-c", "scripts/mac-layer-c-verify.sh", "--out-dir", auto)
    # Keep independent evidence when the benchmark or the APFS drill failed.
    receipt["dev_full"] = full_suite(auto / "tests.log")
    if receipt["dev_full"]:
        step("release-tests", "blood", "test", "--no-color", "--show-output", "--release")
        receipt["release_full"] = full_suite(out / "release-tests.log")
        for mode, filename in (("dev", "recolo-macos"), ("release", "recolo-macos-release")):
            binary = auto / filename
            if binary.is_file() and os.access(binary, os.X_OK):
                step("clock-" + mode, sys.executable, "-B", "scripts/check-study-clock.py", binary)
                if mode == "release":
                    step("bench-all", binary, "--bench-all")
        if step("package", "scripts/build-macos-dmg.sh", "--version", VERSION, "--out-dir", package):
            dmg = f"Recolo-{VERSION}-arm64.dmg"
            step("checksum", "shasum", "-a", "256", "-c", dmg + ".sha256", cwd=package)
            step("image", "hdiutil", "verify", package / dmg)
    binaries = (auto / "recolo-macos", auto / "recolo-macos-release",
                package / "Recolo.app/Contents/MacOS/recolo", package / f"Recolo-{VERSION}-arm64.dmg")
    receipt["sha256"] = {str(p.relative_to(out)): file_digest(p) for p in binaries if p.is_file()}
    receipt["end_utc"] = utc()
    record()
    check_revision(pin)
    required = {"layer-c", "release-tests", "clock-dev", "clock-release", "bench-all",
                "package", "checksum", "image"}
    ok = (receipt["dev_full"] and receipt.get("release_full") and
          required == set(receipt["steps"]) and not any(receipt["steps"].values()))
    print(f"Automated checks {'passed' if ok else 'failed or incomplete'}. See {out}/run.json")
    print("HOLD. Complete manual checks and share/REPORT.md. No sign-off or upload performed.")
    return 0 if ok else 1


def pack(out, pin):
    # Never recurse over the output directory. Only reviewed, flat files in share/ are eligible.
    share, receipt = out / "share", out / "run.json"
    if share.is_symlink() or receipt.is_symlink() or not receipt.is_file() or receipt.stat().st_nlink != 1:
        raise ValueError("expected original receipt and a real share directory")
    if json.loads(receipt.read_text()).get("revision") != pin:
        raise ValueError("receipt revision mismatch")
    files = [receipt, *sorted(share.iterdir())]
    for item in files:
        if (item.is_symlink() or not item.is_file() or item.stat().st_nlink != 1
                or not re.fullmatch(r"[A-Za-z0-9_-]+\.(md|txt|json|log|png|jpg|mov|mp4)", item.name)):
            raise ValueError(f"unexpected attachment: {item.name}")
    report = (share / "REPORT.md").read_text()
    if pin not in report or not re.search(r"\*\*结论\s+(GO|HOLD|NO-GO)\*\*", report):
        raise ValueError("fill in the pinned report and decision before packing")
    archive = out / "evidence.zip"
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED) as bundle:
        for item in files:
            bundle.write(item, arcname=item.relative_to(out))
    checksum = f"{file_digest(archive)}  {archive.name}\n"
    (out / "evidence.zip.sha256").write_text(checksum)
    print(f"{archive}\n{checksum}No upload performed.")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("probe", "run", "pack"):
        command = commands.add_parser(name)
        command.add_argument("--expect", required=True, help="full commit ID supplied by the requester")
        if name != "probe":
            command.add_argument("--out", required=True, type=Path, help="build/<unique-run-name>")
        if name == "run":
            command.add_argument("--physical-mac", action="store_true",
                                 help="operator has confirmed bare metal and physical APFS storage")
        if name == "pack":
            command.add_argument("--reviewed", action="store_true", required=True,
                                 help="operator reviewed run.json and every file in share/ for disclosure")
    args = parser.parse_args()
    check_revision(args.expect)
    if args.command != "probe":
        out = args.out.parent.resolve() / args.out.name
        if (out.parent != ROOT / "build" or out.is_symlink()
                or not re.fullmatch(r"[A-Za-z0-9_-]+", out.name)):
            raise ValueError("use a simple run name directly under build/, no symlinks")
        if args.command == "pack":
            return pack(out, args.expect)
    host, reasons = probe()
    print(json.dumps({"revision": args.expect, "host": host, "utc": utc()}, indent=2))
    if reasons:
        print("Layer C: NOT RUN (" + ", ".join(reasons) + ")")
        return 2
    if args.command == "probe":
        print("Prerequisites detected. Independently confirm physical Mac, APFS backing and GUI access.")
        return 0
    if not args.physical_mac:
        print("Layer C: NOT RUN (physical hardware and storage not confirmed)")
        return 2
    return run(out, args.expect, host)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        sys.exit(f"HOLD: {exc}")
