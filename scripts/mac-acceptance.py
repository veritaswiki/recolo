#!/usr/bin/env python3
"""Check a pinned build, run separate Mac diagnostics or physical tests, and pack reviewed evidence."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import platform
import plistlib
import re
import subprocess
import sys
import zipfile


ROOT = Path(__file__).resolve().parents[1]
VERSION = "0.5.4"
TEST_COUNT = 235  # Both full suites at this candidate. A change needs investigation.
ROWS = ("C1", "C2", "C3", "C4", "C5", "C6", "C7", "H", "L", "M", "U", "D")
FRAMEWORKS = ("AppKit", "CoreFoundation", "CoreGraphics", "CoreVideo", "Foundation",
              "QuartzCore", "WebKit", "AVFoundation", "Accelerate")
EXCLUDE_ENV = {
    "APPLE_DEVELOPER_ID", "APPLE_NOTARY_PROFILE", "APPLE_ID", "APPLE_TEAM_ID",
    "APPLE_APP_PASSWORD", "RECOLO_OPT_FLAGS", "RECOLO_KATEX_DIR", "TZ",
    "APPLE_CERT_P12_BASE64", "APPLE_CERT_PASSWORD", "SPARKLE_PRIVATE_KEY",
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


def disk_plist(*args):
    value = plistlib.loads(output("diskutil", *args))
    if not isinstance(value, dict):
        raise ValueError("invalid disk metadata")
    return value


def virtual_media(info):
    details = " ".join(str(info.get(field, "")) for field in
                       ("BusProtocol", "MediaName", "DeviceTreePath")).lower()
    return any(tag in details for tag in ("disk image", "virtio", "virtual", "ram disk", "vmware"))


def storage():
    """Resolve the APFS volume through its container to every backing whole disk.

    An APFS volume is normally synthesized. Testing its own 'physical' flag or
    just checking its filesystem type is insufficient. Never log raw plists.
    """
    result = {"apfs": False, "physical_stores": False}
    try:
        device = output("df", "-P", ROOT).splitlines()[1].split()[0].decode()
        if not re.fullmatch(r"/dev/disk\d+(s\d+)+", device):
            return result
        volume = disk_plist("info", "-plist", device)
        result["apfs"] = str(volume.get("FilesystemType", "")).lower() == "apfs"
        if not result["apfs"] or virtual_media(volume):
            return result
        identifier = device.removeprefix("/dev/")
        candidates = [c for c in disk_plist("apfs", "list", "-plist")["Containers"]
                      if any(v.get("DeviceIdentifier") == identifier for v in c["Volumes"])]
        if len(candidates) != 1 or not candidates[0]["PhysicalStores"]:
            return result
        physical = disk_plist("list", "-plist", "physical")["WholeDisks"]
        for store in candidates[0]["PhysicalStores"]:
            disk = store["DeviceIdentifier"]
            if not re.fullmatch(r"disk\d+(s\d+)?", disk):
                return result
            part = disk_plist("info", "-plist", disk)
            whole = part.get("ParentWholeDisk") if "s" in disk[4:] else disk
            if virtual_media(part) or not whole or whole not in physical:
                return result
            info = disk_plist("info", "-plist", whole)
            if (not info.get("BusProtocol") or virtual_media(info) or
                    str(info.get("VirtualOrPhysical", "Physical")).lower() != "physical"):
                return result
        result["physical_stores"] = True
    except (AttributeError, IndexError, KeyError, OSError, TypeError, ValueError,
            plistlib.InvalidFileException, subprocess.SubprocessError):
        pass
    return result


def probe(diagnostic=False):
    host = {"system": platform.system(), "arch": platform.machine(), "python": platform.python_version()}
    if host["system"] != "Darwin":
        return host, ["Linux Orb" if host["system"] == "Linux" else host["system"]]
    host.update(
        macos=query("sw_vers", "-productVersion"), build=query("sw_vers", "-buildVersion"),
        model=query("sysctl", "-n", "hw.model"), chip=query("sysctl", "-n", "machdep.cpu.brand_string"),
        translated=query("sysctl", "-n", "sysctl.proc_translated") or "unknown",
        hypervisor=query("sysctl", "-n", "kern.hv_vmm_present") or "unknown",
        vm_kernel="VMAPPLE" in query("sysctl", "-n", "kern.version").upper(),
        blood=query("blood", "--version"), **storage(),
    )
    reasons = []
    if host["arch"] != "arm64" or host["translated"] == "1" or not host["chip"].startswith("Apple "):
        reasons.append("native Apple Silicon required")
    if not diagnostic:
        if (not host["model"] or "virtual" in (host["model"] + host["chip"]).lower()
                or host["hypervisor"] != "0" or host["translated"] != "0" or host["vm_kernel"]):
            reasons.append("unknown hardware or VM detected")
        if not host["apfs"]:
            reasons.append("APFS not verified")
        elif not host["physical_stores"]:
            reasons.append("physical APFS backing not verified")
    major = host["macos"].split(".")[0]
    if not major.isdigit() or int(major) < 15:
        reasons.append("macOS 15+ required")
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


def suite_totals(log):
    if not log.is_file():
        return {}
    lines = log.read_text(errors="replace").strip().splitlines()
    if not lines or not lines[-1].startswith("ok "):
        return {}
    return {k: int(v) for k, v in re.findall(r"\b(\w+)=(\d+)(?=\s|$)", lines[-1])}


def full_suite(log):
    numbers = suite_totals(log)
    expected = {"picked": TEST_COUNT, "executed": TEST_COUNT, "passed": TEST_COUNT,
                "failed": 0, "skipped": 0, "refused": 0}
    return all(numbers.get(k) == v for k, v in expected.items())


def benchmark_ok(log):
    if not log.is_file():
        return False
    text = log.read_text(errors="replace")
    if not re.search(r"\(samples=[1-9]\d*\)", text):
        return False
    try:
        for job, limit in (("single_step", 1e-4), ("pool48", 1e-3)):
            for backend in ("SimdF32x4", "BlasLive"):
                lines = re.findall(rf"^{job} +{backend} +: P50=(\S+) ms +P95=(\S+) ms(.*)$",
                                   text, flags=re.MULTILINE)
                if len(lines) != 1:
                    return False
                p50, p95, tail = lines[0]
                if not 0 <= float(p50) <= float(p95) < math.inf:
                    return False
                if backend == "BlasLive":
                    diff = re.fullmatch(r" +\(checksum_diff=([^)]+)\)", tail)
                    if not diff or not abs(float(diff[1])) < limit:
                        return False
    except ValueError:
        return False
    return True


def recovery_ok(log):
    if not log.is_file():
        return False
    text = log.read_text(errors="replace")
    return (text.count("SIGKILL acknowledged=") == 5 and text.count("integrity_check=ok") == 5
            and text.count("destination absent") == 2 and "Full media retry, no overwrite" in text
            and "116 files verified, 7 invalid sources and 15 damaged backups rejected" in text)


def test_environment():
    clean = {k: v for k, v in os.environ.items() if k not in EXCLUDE_ENV}
    clean.update(BLOOD_NO_VERDICT_CACHE="1", PYTHONDONTWRITEBYTECODE="1", GIT_TERMINAL_PROMPT="0")
    return clean


def file_digest(path):
    digest = sha256()
    with path.open("rb") as data:
        for chunk in iter(lambda: data.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def start_receipt(out, pin, host, mode, reasons=()):
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    (out / "share").mkdir()
    if mode == "physical":
        form = (ROOT / "docs/MAC-ACCEPTANCE-RESULT.md").read_text()
    else:
        reason = ", ".join(reasons) or ("diagnostic mode" if mode == "diagnose" else "probe only")
        form = ("# Recolo · " + mode + "\n\n**结论　HOLD**　@PIN@\n\n"
                "Layer C: NOT RUN (" + reason + ")\n\n"
                "PASS 0 / FAIL 0 / NOT RUN 12\n\n"
                "| ID | Layer C |\n| --- | --- |\n"
                + "".join(f"| {row} | NOT RUN |\n" for row in ROWS)
                + "\n环境摘要和修订号见 run.json。需要物理 Apple Silicon Mac 和可核实的实盘 APFS 再验收。\n")
        if mode == "diagnose":
            form += "\n" + (ROOT / "docs/MAC-DIAGNOSTIC-RESULT.md").read_text()
    (out / "share/REPORT.md").write_text(form.replace("@PIN@", pin))
    return {"revision": pin, "start_utc": utc(), "host": host, "mode": mode,
            "operator_confirmed_physical": mode == "physical", "blockers": list(reasons),
            "steps": {}, "checks": {}, "manual_signoff": "outside this script"}


def record(out, receipt):
    (out / "run.json").write_text(json.dumps(receipt, indent=2) + "\n")


def linkage_ok(log):
    text = log.read_text(errors="replace")
    return all(f"/{f}.framework/" in text for f in FRAMEWORKS)


def diagnosis(out, auto, step):
    """Run normal build commands directly. A VM must never call the hardware harness."""
    auto.mkdir()
    blood = ("blood", "--frozen")
    step("fetch", "scripts/fetch-locked.sh")
    step("check", *blood, "check")
    step("lint", *blood, "lint", "apps/desktop", "pkg/domain", "pkg/sched",
         "pkg/storage", "pkg/ui", "pkg/platform_mac")
    step("tests", *blood, "test", "--no-color", "--show-output", verify=full_suite)
    step("stage", "scripts/stage-mac-resources.sh", auto)
    for mode, filename in (("dev", "recolo-macos"), ("release", "recolo-macos-release")):
        binary = auto / filename
        if not step("build-" + mode, *blood, "build", "recolo.app.main", "--" + mode, "-o", binary,
                    verify=lambda p: not re.search(r"(?i)\bwarning[: ]", p.read_text(errors="replace"))):
            continue
        step("link-" + mode, "otool", "-L", binary, verify=linkage_ok)
        for n in (1, 2):
            step(f"smoke-{mode}-{n}", binary, "--smoke", cwd=out)
        if mode == "dev":
            step("recovery", sys.executable, "-B", "scripts/check-crash-recovery.py", binary,
                 auto / "diagnostic-recovery", verify=recovery_ok)
        else:
            step("rwkv", binary, "--bench-rwkv", verify=benchmark_ok)


def run(out, pin, host, diagnostic=False, window=False):
    receipt = start_receipt(out, pin, host, "diagnose" if diagnostic else "physical")
    receipt["window"] = window
    auto, package = out / "auto", out / "package"
    record(out, receipt)

    def step(name, *args, cwd=ROOT, verify=None):
        print(f"[{utc()}] {name}", flush=True)
        with (out / (name + ".log")).open("xb") as log:
            try:
                rc = subprocess.run(args, cwd=cwd, env=test_environment(), stdout=log,
                                    stderr=subprocess.STDOUT).returncode
            except OSError as error:
                log.write(str(error).encode())
                rc = 127
        receipt["steps"][name] = rc
        valid = rc == 0 and (verify is None or verify(out / (name + ".log")))
        receipt["checks"][name] = valid
        print(f"  exit {rc} {'PASS' if valid else 'FAIL'} ({name}.log)", flush=True)
        record(out, receipt)
        return valid

    if diagnostic:
        diagnosis(out, auto, step)
    else:
        step("layer-c", "scripts/mac-layer-c-verify.sh", "--physical-mac", "--out-dir", auto,
             verify=lambda _: benchmark_ok(auto / "rwkv.log") and recovery_ok(auto / "item3-apfs-sigkill.log"))
    tests = (out if diagnostic else auto) / "tests.log"
    receipt["dev_full"] = full_suite(tests)
    if diagnostic or receipt["dev_full"]:
        step("release-tests", "blood", "--frozen", "test", "--no-color", "--show-output", "--release",
             verify=full_suite)
        step("card-host", "scripts/test-mac-host.sh", "--window" if window else "--compile-only")
        for mode, filename in (("dev", "recolo-macos"), ("release", "recolo-macos-release")):
            binary = auto / filename
            if binary.is_file() and os.access(binary, os.X_OK):
                step("clock-" + mode, sys.executable, "-B", "scripts/check-study-clock.py", binary)
                if mode == "release":
                    step("bench-all", binary, "--bench-all")
                    drills = auto / ("diagnostic-recovery" if diagnostic else "apfs-sigkill-drill")
                    step("sample", sys.executable, "-B", "scripts/qa-sample.py", "create", binary, drills,
                         out / "sample")
        if step("package", "scripts/build-macos-dmg.sh", "--version", VERSION, "--out-dir", package):
            dmg = f"Recolo-{VERSION}-arm64.dmg"
            step("checksum", "shasum", "-a", "256", "-c", dmg + ".sha256", cwd=package)
            step("image", "hdiutil", "verify", package / dmg)
    receipt["release_full"] = full_suite(out / "release-tests.log")
    receipt["totals"] = {"default": suite_totals(tests), "release": suite_totals(out / "release-tests.log")}
    binaries = (auto / "recolo-macos", auto / "recolo-macos-release",
                package / "Recolo.app/Contents/MacOS/recolo", package / f"Recolo-{VERSION}-arm64.dmg")
    receipt["sha256"] = {str(p.relative_to(out)): file_digest(p) for p in binaries if p.is_file()}
    receipt["end_utc"] = utc()
    required = {"release-tests", "card-host", "clock-dev", "clock-release", "bench-all", "sample",
                "package", "checksum", "image"}
    required.update({"tests", "recovery", "rwkv"} if diagnostic else {"layer-c"})
    receipt["automated_ok"] = False
    record(out, receipt)
    check_revision(pin)
    ok = (receipt["dev_full"] and receipt["release_full"] and len(receipt["sha256"]) == 4
          and required <= receipt["checks"].keys() and all(receipt["checks"].values()))
    receipt["automated_ok"] = ok
    record(out, receipt)
    print(f"Automated checks {'passed' if ok else 'failed or incomplete'}. See {out}/run.json")
    if diagnostic:
        print("Diagnostics only. Layer C: NOT RUN | PASS 0 / FAIL 0 / NOT RUN 12")
    print("HOLD. Complete manual checks and share/REPORT.md. No sign-off or upload performed.")
    return 0 if ok else 1


def pack(out, pin):
    # Never recurse over the output directory. Only reviewed, flat files in share/ are eligible.
    share, receipt = out / "share", out / "run.json"
    if share.is_symlink() or receipt.is_symlink() or not receipt.is_file() or receipt.stat().st_nlink != 1:
        raise ValueError("expected original receipt and a real share directory")
    meta = json.loads(receipt.read_text())
    if meta.get("revision") != pin or meta.get("mode") not in ("diagnose", "physical", "probe"):
        raise ValueError("receipt revision mismatch")
    files = [receipt, *sorted(share.iterdir())]
    for item in files:
        if (item.is_symlink() or not item.is_file() or item.stat().st_nlink != 1
                or not re.fullmatch(r"[A-Za-z0-9_-]+\.(md|txt|json|log|png|jpg|mov|mp4)", item.name)):
            raise ValueError(f"unexpected attachment: {item.name}")
    report = (share / "REPORT.md").read_text()
    decisions = re.findall(r"^\*\*结论\s+(GO|HOLD|NO-GO)\*\*", report, flags=re.MULTILINE)
    if pin not in report or len(decisions) != 1:
        raise ValueError("fill in the pinned report and decision before packing")
    rows = []
    for line in report.splitlines():
        cells = [col.strip() for col in line.split("|")]
        if len(cells) > 3 and cells[1] in ROWS:
            rows.append((cells[1], cells[3] if meta["mode"] == "physical" else cells[2]))
    if sorted(key for key, _ in rows) != sorted(ROWS) or any(
            value not in ("PASS", "FAIL", "NOT RUN") for _, value in rows):
        raise ValueError("fill all 12 Layer C statuses exactly once")
    if meta["mode"] != "physical":
        if (decisions != ["HOLD"] or any(v != "NOT RUN" for _, v in rows)
                or "PASS 0 / FAIL 0 / NOT RUN 12" not in report):
            raise ValueError("probe and diagnostic reports must stay HOLD with Layer C entirely NOT RUN")
        if meta["mode"] == "diagnose":
            results = re.findall(r"^\| (V\d\d) \|[^|\n]+\| (?:PASS|FAIL|NOT RUN) \|", report, re.M)
            if sorted(results) != [f"V{i:02}" for i in range(1, 13)]:
                raise ValueError("fill the 12 diagnostic rows separately from Layer C")
    elif decisions == ["GO"] and (not meta.get("operator_confirmed_physical")
                                  or not meta.get("automated_ok") or any(v != "PASS" for _, v in rows)):
        raise ValueError("GO requires confirmed hardware, automated checks and all 12 manual results")
    archive = out / "evidence.zip"
    checksum_file = out / "evidence.zip.sha256"
    if os.path.lexists(checksum_file):
        raise FileExistsError("evidence checksum already exists")
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED) as bundle:
        for item in files:
            bundle.write(item, arcname=item.relative_to(out))
    with zipfile.ZipFile(archive) as bundle:
        if bundle.testzip() is not None:
            raise ValueError("archive integrity check failed")
    checksum = f"{file_digest(archive)}  {archive.name}\n"
    with checksum_file.open("x") as target:
        target.write(checksum)
    print(f"{archive}\n{archive.stat().st_size} bytes\n{checksum}No upload performed.")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("probe", "diagnose", "run", "pack"):
        command = commands.add_parser(name)
        command.add_argument("--expect", required=True, help="full commit ID supplied by the requester")
        command.add_argument("--out", required=name != "probe", type=Path,
                             help="build/<unique-run-name> (optional packable HOLD receipt on probe)")
        if name in ("diagnose", "run"):
            command.add_argument("--window", action="store_true", help="open the isolated AppKit test window")
        if name == "run":
            command.add_argument("--physical-mac", action="store_true",
                                 help="operator has confirmed bare metal and physical APFS storage")
        if name == "pack":
            command.add_argument("--reviewed", action="store_true", required=True,
                                 help="operator reviewed run.json and every file in share/ for disclosure")
    args = parser.parse_args()
    check_revision(args.expect)
    if args.out is not None:
        out = args.out.parent.resolve() / args.out.name
        if (out.parent != ROOT / "build" or out.is_symlink()
                or not re.fullmatch(r"[A-Za-z0-9_-]+", out.name)):
            raise ValueError("use a simple run name directly under build/, no symlinks")
        if args.command == "pack":
            return pack(out, args.expect)
    diagnostic = args.command == "diagnose"
    host, reasons = probe(diagnostic)
    print(json.dumps({"revision": args.expect, "host": host, "utc": utc()}, indent=2))
    if args.command == "run" and not args.physical_mac and not reasons:
        reasons.append("physical hardware and storage not confirmed")
    if args.out is not None and (args.command == "probe" or reasons):
        receipt = start_receipt(out, args.expect, host, "probe", reasons)
        receipt["end_utc"] = utc()
        record(out, receipt)
        print(f"HOLD receipt ready for review at {out}/share/REPORT.md")
    if reasons:
        print("Layer C: NOT RUN (" + ", ".join(reasons) + ")")
        return 2
    if args.command == "probe":
        print("Prerequisites detected. Independently confirm physical Mac, APFS backing and GUI access.")
        return 0
    return run(out, args.expect, host, diagnostic=diagnostic, window=args.window)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        sys.exit(f"HOLD: {exc}")
