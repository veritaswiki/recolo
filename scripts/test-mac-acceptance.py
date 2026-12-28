"""Portable guardrail tests for the Mac QA handoff. These do not execute Layer C."""

from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile


spec = spec_from_file_location("acceptance", Path(__file__).with_name("mac-acceptance.py"))
qa = module_from_spec(spec)
spec.loader.exec_module(qa)
sample_spec = spec_from_file_location("sample", Path(__file__).with_name("qa-sample.py"))
sample = module_from_spec(sample_spec)
sample_spec.loader.exec_module(sample)
PIN = "3" * 40
TOTALS = f"ok listed=0 picked={qa.TEST_COUNT} executed={qa.TEST_COUNT} passed={qa.TEST_COUNT} failed=0 skipped=0 refused=0"
BENCHMARK = """=== fixture (samples=5) ===
single_step SimdF32x4 : P50=1.0 ms  P95=1.2 ms
single_step BlasLive  : P50=0.5 ms  P95=1.4 ms  (checksum_diff=0.0)
pool48      SimdF32x4 : P50=3.2 ms  P95=3.7 ms
pool48      BlasLive  : P50=2.3 ms  P95=2.4 ms  (checksum_diff=3.0e-6)
"""
RECOVERY = ("SIGKILL acknowledged=3 integrity_check=ok\n" * 5 + "destination absent\n" * 2
            + "Full media retry, no overwrite\n116 files verified, 7 invalid sources and 15 damaged backups rejected\n")


class HandoffTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()

    def test_checkout(self):
        with patch.object(qa, "output", side_effect=[PIN.encode(), b""]):
            qa.check_revision(PIN)
        for expected, status in ((PIN[:7], b""), ("4" * 40, b""), (PIN, b"?? extra\n")):
            with patch.object(qa, "output", side_effect=[PIN.encode(), status]), self.assertRaises(ValueError):
                qa.check_revision(expected)

    def test_fetch_only_writes_in_disposable_manifests(self):
        # Run the real helper against synthetic packages, including when a
        # future package manager rewrites the lock or partially fails.
        root = self.root / "path with spaces"
        for name in ("scripts", "apps/desktop", "pkg/ui", "bin", "tmp"):
            (root / name).mkdir(parents=True)
        helper = root / "scripts/fetch-locked.sh"
        helper.write_bytes((qa.ROOT / "scripts/fetch-locked.sh").read_bytes())
        for name in ("workspace.blood", "package.lock", "apps/desktop/package.blood", "pkg/ui/package.blood"):
            (root / name).write_text(name)
        fake = root / "bin/blood"
        fake.write_text("""#!/bin/sh
set -eu
echo "$*" >> "$BASE/calls"
if [ "$*" = "--frozen pkg fetch --offline" ]; then
    test "$PWD" = "$BASE"
    test "$CASE" = warm || test -f "$BASE/receipt"
    exit
fi
test "$*" = "pkg fetch"
test "$PWD" != "$BASE"
test -f apps/desktop/package.blood && test -f pkg/ui/package.blood || exit 9
test -f workspace.blood
test ! -f calls
if [ "$CASE" = rewrite ]; then echo change >>package.lock; fi
if [ "$CASE" = failure ]; then exit 7; fi
touch "$BASE/receipt"
""")
        fake.chmod(0o700)
        frozen = "--frozen pkg fetch --offline"
        for mode, code, calls in (("warm", 0, [frozen]), ("cold", 0, [frozen, "pkg fetch", frozen]),
                                  ("rewrite", 1, [frozen, "pkg fetch"]), ("failure", 7, [frozen, "pkg fetch"])):
            (root / "calls").write_text("")
            (root / "receipt").unlink(missing_ok=True)
            env = dict(os.environ, PATH=str(root / "bin") + os.pathsep + os.environ["PATH"],
                       TMPDIR=str(root / "tmp"), CASE=mode, BASE=str(root))
            result = subprocess.run(["bash", helper], cwd=self.root, env=env, capture_output=True)
            self.assertEqual(result.returncode, code, (mode, result.stderr))
            self.assertEqual((root / "calls").read_text().splitlines(), calls)
            self.assertEqual((root / "package.lock").read_text(), "package.lock")
            self.assertEqual(list((root / "tmp").iterdir()), [])

    def test_non_mac_cannot_be_overridden(self):
        for command, flags in (("run", ["--physical-mac"]), ("diagnose", ["--window"]), ("probe", [])):
            out = self.root / "build" / command
            with patch.object(qa.platform, "system", return_value="Linux"), patch.object(qa, "run") as run, \
                 patch.object(qa, "check_revision"), patch.object(qa, "ROOT", self.root), \
                 patch.object(sys, "argv", ["qa", command, "--expect", PIN, *flags, "--out", str(out)]), \
                 redirect_stdout(StringIO()) as log:
                self.assertEqual(qa.main(), 2)
                self.assertIn("Layer C: NOT RUN (Linux Orb)", log.getvalue())
                run.assert_not_called()
                self.assertEqual(json.loads((out / "run.json").read_text())["mode"], "probe")
                self.assertEqual(qa.pack(out, PIN), 0)
                with zipfile.ZipFile(out / "evidence.zip") as bundle:
                    self.assertEqual(bundle.read("share/REPORT.md").count(b"| NOT RUN |"), 12)

    def test_invalid_output_and_implicit_hardware_confirmation(self):
        output = self.root / "build"
        output.mkdir()
        (output / "link").symlink_to(self.root, target_is_directory=True)
        with patch.object(qa, "probe", return_value=({}, [])), patch.object(qa, "run") as run, \
             patch.object(qa, "check_revision"), patch.object(qa, "ROOT", self.root), redirect_stdout(StringIO()):
            for folder in (self.root / "elsewhere", output / "link", output / ".private", output / "nested/run"):
                with patch.object(sys, "argv", ["qa", "run", "--expect", PIN, "--out", str(folder)]), \
                     self.assertRaises(ValueError):
                    qa.main()
            with patch.object(sys, "argv", ["qa", "run", "--expect", PIN, "--out", str(output / "test")]):
                self.assertEqual(qa.main(), 2)
            run.assert_not_called()

    def test_vm_and_translation_signals(self):
        answers = {"hw.model": "VirtualMac2,1", "sysctl.proc_translated": "1", "-productVersion": "15.0",
                   "kern.hv_vmm_present": "1", "machdep.cpu.brand_string": "Apple M1"}
        with patch.object(qa.platform, "system", return_value="Darwin"), \
             patch.object(qa.platform, "machine", return_value="arm64"), \
             patch.object(qa, "storage", return_value={"apfs": False, "physical_stores": False}), \
             patch.object(qa, "query", side_effect=lambda *args: answers.get(args[-1], "test")):
            _, reasons = qa.probe()
            self.assertIn("unknown hardware or VM detected", reasons)
            self.assertIn("native Apple Silicon required", reasons)
            self.assertIn("APFS not verified", reasons)

    def test_diagnostic_is_independent_of_hypervisor_and_backing(self):
        answers = {"hw.model": "Mac15,7", "sysctl.proc_translated": "0", "-productVersion": "15.0",
                   "kern.hv_vmm_present": "0", "machdep.cpu.brand_string": "Apple M3", "kern.version": "ARM64"}
        storage = {"apfs": True, "physical_stores": True}
        with patch.object(qa.platform, "system", return_value="Darwin"), \
             patch.object(qa.platform, "machine", return_value="arm64"), \
             patch.object(qa, "storage", return_value=storage), patch.object(qa.os.path, "lexists", return_value=False), \
             patch.object(qa, "query", side_effect=lambda *args: answers.get(args[-1], "test")):
            self.assertFalse(qa.probe()[1])
            for field, value in (("kern.hv_vmm_present", "1"), ("kern.hv_vmm_present", ""),
                                 ("hw.model", "VirtualMac2,1"), ("kern.version", "RELEASE_ARM64_VMAPPLE"),
                                 ("machdep.cpu.brand_string", "Apple M4 Pro (Virtual)")):
                with patch.dict(answers, {field: value}):
                    self.assertIn("unknown hardware or VM detected", qa.probe()[1])
                    self.assertFalse(qa.probe(diagnostic=True)[1])
            storage["physical_stores"] = False
            self.assertIn("physical APFS backing not verified", qa.probe()[1])
            self.assertFalse(qa.probe(diagnostic=True)[1])
            answers["-productVersion"] = "14.4"
            self.assertIn("macOS 15+ required", qa.probe(diagnostic=True)[1])

    def test_volume_container_and_actual_disk_are_matched(self):
        def read(kind="apfs", volume="disk3s1", medium="Apple SSD", physical="disk0", protocol="Apple Fabric"):
            plists = [{"FilesystemType": kind, "VolumeName": "private"},
                      {"Containers": [{"Volumes": [{"DeviceIdentifier": volume}],
                                       "PhysicalStores": [{"DeviceIdentifier": "disk0s2"}]}]},
                      {"WholeDisks": [physical]}, {"ParentWholeDisk": "disk0"},
                      {"MediaName": medium, "BusProtocol": protocol}]
            df = b"Filesystem ...\n/dev/disk3s1 123 234 ..."
            with patch.object(qa, "output", side_effect=[df, *map(qa.plistlib.dumps, plists)]):
                return qa.storage()
        self.assertEqual(read(), {"apfs": True, "physical_stores": True})
        self.assertEqual(read(kind="hfs"), {"apfs": False, "physical_stores": False})
        for overrides in ({"volume": "disk3s2"}, {"physical": "disk1"}, {"protocol": "Disk Image"},
                          {"medium": "Apple Inc. VirtIO Block Media"}, {"protocol": ""}):
            self.assertEqual(read(**overrides), {"apfs": True, "physical_stores": False})
        with patch.object(qa, "output", return_value=b""):
            self.assertFalse(qa.storage()["apfs"])

    def test_failed_build_preserves_receipt_and_skips_packaging(self):
        out = self.root / "run"
        with patch.object(qa, "check_revision"), redirect_stdout(StringIO()), \
             patch.object(qa.subprocess, "run", side_effect=OSError("test stub")) as process:
            self.assertEqual(qa.run(out, PIN, {"system": "test stub"}), 1)
            process.assert_called_once()
            with self.assertRaises(FileExistsError):
                qa.run(out, PIN, {})
        receipt = json.loads((out / "run.json").read_text())
        self.assertEqual(receipt["steps"], {"layer-c": 127})
        self.assertFalse(receipt["dev_full"])
        self.assertEqual(receipt["sha256"], {})
        self.assertIn(PIN, (out / "share/REPORT.md").read_text())
        with self.assertRaises(ValueError):
            qa.pack(out, PIN)

    def test_signing_and_timezone_are_not_inherited(self):
        with patch.dict(os.environ, {key: "test-only" for key in qa.EXCLUDE_ENV}):
            env = qa.test_environment()
            self.assertFalse(qa.EXCLUDE_ENV.intersection(env))
            self.assertEqual(env["BLOOD_NO_VERDICT_CACHE"], "1")
            self.assertEqual(os.environ["APPLE_NOTARY_PROFILE"], "test-only")

    def test_sample_comparison_checks_actual_bytes_and_both_trees(self):
        full = self.root / "backup"
        (full / "records").mkdir(parents=True)
        source, restored = self.root / "src", self.root / "dst"
        for folder in (full, source, restored):
            (folder / "media/中文").mkdir(parents=True)
            (folder / "media/中文/test.bin").write_bytes(b"123")
        (full / "records/snapshot.json").write_bytes(b"{}")
        def row(path, data):
            return {"path": path, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        manifest = {"format": "recolo.full", "version": 1, "records": [row("snapshot.json", b"{}")],
                    "media": [row("media/中文/test.bin", b"123")]}
        (full / "backup.json").write_text(json.dumps(manifest))
        with redirect_stdout(StringIO()):
            sample.verify(full, [source, restored])
            for folder in (full, source, restored):
                file = folder / "media/中文/test.bin"
                file.write_bytes(b"124")
                with self.assertRaises(ValueError):
                    sample.verify(full, [source, restored])
                file.write_bytes(b"123")
            link = restored / "media/alias"
            link.symlink_to(source / "media")
            with self.assertRaises(ValueError):
                sample.verify(full, [source, restored])
            link.unlink()
            manifest["media"] *= 2
            (full / "backup.json").write_text(json.dumps(manifest))
            with self.assertRaises(ValueError):
                sample.verify(full, [source, restored])

    def test_fixture_rejects_unmarked_databases_and_existing_destinations(self):
        vault = self.root / "drill-test/vault"
        vault.mkdir(parents=True)
        (vault / "recolo.sqlite3").write_bytes(b"unchanged")
        marker = vault / "recolo-drill-v1"
        marker.write_bytes(b"other")
        with self.assertRaises(ValueError):
            sample.create(Path(sys.executable), self.root, self.root / "missing")
        self.assertFalse((self.root / "missing").exists())
        marker.write_bytes(b"synthetic")
        with self.assertRaises(FileExistsError):
            sample.create(Path(sys.executable), self.root, vault)
        self.assertEqual((vault / "recolo.sqlite3").read_bytes(), b"unchanged")

    def test_both_suites_need_the_whole_summary(self):
        log = self.root / "tests.log"
        self.assertFalse(qa.full_suite(log))
        ok = TOTALS
        for bad in ("", "ok", ok.replace(str(qa.TEST_COUNT), "0"), ok.replace(str(qa.TEST_COUNT), "173"),
                    ok.replace(f"passed={qa.TEST_COUNT}", ""),
                    ok.replace("skipped=0", "skipped=1"), ok.replace("refused=0", "refused=1"), ok + "\nerror"):
            log.write_text(bad)
            self.assertFalse(qa.full_suite(log))
        log.write_text(f"detail\n{ok}\n")
        self.assertTrue(qa.full_suite(log))

    def test_incomplete_or_non_finite_metrics_cannot_pass(self):
        log = self.root / "sample.log"
        self.assertFalse(qa.benchmark_ok(log))
        self.assertFalse(qa.recovery_ok(log))
        log.write_text(BENCHMARK)
        self.assertTrue(qa.benchmark_ok(log))
        for before, after in (("1.2", "0.9"), ("1.0", "nan"), ("2.4", "inf"), ("samples=5", "samples=0"),
                              ("diff=0.0", "diff=0.0001"), ("diff=3.0e-6", "diff=NaN"), ("pool48", "pool40")):
            log.write_text(BENCHMARK.replace(before, after))
            self.assertFalse(qa.benchmark_ok(log), after)
        log.write_text(RECOVERY)
        self.assertTrue(qa.recovery_ok(log))
        log.write_text(RECOVERY.replace("destination absent", "published", 1))
        self.assertFalse(qa.recovery_ok(log))

    def test_vm_checks_both_binaries_but_cannot_sign_off(self):
        out = self.root / "diagnostic"
        commands = []

        def stub(args, cwd, env, stdout, stderr):
            # Synthetic logs to exercise the runner only. No Apple commands are executed.
            commands.append(tuple(map(str, args)))
            self.assertFalse(qa.EXCLUDE_ENV.intersection(env))
            if args[0] == "blood":
                self.assertEqual(args[1], "--frozen")
                if args[2] == "build":
                    Path(args[-1]).write_bytes(b"fixture")
                    Path(args[-1]).chmod(0o700)
                elif args[2] == "test":
                    stdout.write(TOTALS.encode())
            if args[0] == "otool":
                stdout.write("\n".join(f"/{f}.framework/test" for f in qa.FRAMEWORKS).encode())
            if args[-1] == "--bench-rwkv":
                stdout.write(BENCHMARK.encode())
            if "scripts/check-crash-recovery.py" in args:
                stdout.write(RECOVERY.encode())
            if args[0] == "scripts/build-macos-dmg.sh":
                binary = out / "package/Recolo.app/Contents/MacOS/recolo"
                binary.parent.mkdir(parents=True)
                binary.write_bytes(b"app")
                (out / f"package/Recolo-{qa.VERSION}-arm64.dmg").write_bytes(b"test")
            return subprocess.CompletedProcess(args, 0)

        with patch.object(qa, "check_revision"), redirect_stdout(StringIO()), \
             patch.object(qa.subprocess, "run", side_effect=stub):
            self.assertEqual(qa.run(out, PIN, {"system": "fixture"}, diagnostic=True, window=True), 0)
        meta = json.loads((out / "run.json").read_text())
        self.assertFalse(meta["operator_confirmed_physical"])
        self.assertTrue(meta["automated_ok"])
        self.assertTrue(meta["window"])
        self.assertEqual(meta["totals"]["default"]["executed"], qa.TEST_COUNT)
        self.assertEqual(meta["totals"]["release"]["executed"], qa.TEST_COUNT)
        self.assertEqual([cmd[4] for cmd in commands if "build" in cmd], ["--dev", "--release"])
        self.assertEqual(sum("--smoke" in cmd for cmd in commands), 4)
        self.assertIn(("scripts/fetch-locked.sh",), commands)
        self.assertIn(("scripts/test-mac-host.sh", "--window"), commands)
        self.assertTrue(any("scripts/qa-sample.py" in command for command in commands))
        self.assertEqual(len(commands), 24)
        self.assertNotIn("scripts/mac-layer-c-verify.sh", str(commands))
        self.assertEqual(len(commands), len(meta["steps"]))
        report = out / "share/REPORT.md"
        with self.assertRaises(ValueError):
            qa.pack(out, PIN)
        complete = re.sub(r"^(\| V\d\d \|[^|\n]+\|) \|", r"\1 NOT RUN |", report.read_text(), flags=re.M)
        for wrong in (complete.replace("HOLD", "GO"), complete.replace("| C3 | NOT RUN |", "| C3 | PASS |")):
            report.write_text(wrong)
            with self.assertRaises(ValueError):
                qa.pack(out, PIN)
        report.write_text(complete)
        with redirect_stdout(StringIO()):
            self.assertEqual(qa.pack(out, PIN), 0)

    def test_go_requires_automatic_and_manual_completion(self):
        out = self.root / "physical"
        meta = qa.start_receipt(out, PIN, {"system": "fixture"}, "physical")
        qa.record(out, meta)
        report = out / "share/REPORT.md"
        template = report.read_text().replace("@DECISION@", "GO")
        complete = re.sub(r"^(\| (?:C[1-7]|[HLMUD]) \|[^|\n]+\|) \|", r"\1 PASS |", template, flags=re.M)
        report.write_text(complete)
        with self.assertRaises(ValueError):
            qa.pack(out, PIN)
        meta["automated_ok"] = True
        qa.record(out, meta)
        for value in ("FAIL", "NOT RUN", ""):
            report.write_text(complete.replace("| PASS |", f"| {value} |", 1))
            with self.assertRaises(ValueError):
                qa.pack(out, PIN)
        report.write_text(complete)
        with redirect_stdout(StringIO()):
            self.assertEqual(qa.pack(out, PIN), 0)

    def prepare_share(self):
        out = self.root / "report"
        qa.record(out, qa.start_receipt(out, PIN, {}, "probe"))
        self.root = out
        return out / "share"

    def test_archive_only_contains_reviewed_files_and_receipt(self):
        share = self.prepare_share()
        (share / "C1-build.log").write_text("reviewed text")
        (self.root / "raw.log").write_text("local-only")
        with redirect_stdout(StringIO()):
            self.assertEqual(qa.pack(self.root, PIN), 0)
        archive = self.root / "evidence.zip"
        with zipfile.ZipFile(archive) as bundle:
            self.assertEqual(set(bundle.namelist()), {"run.json", "share/REPORT.md", "share/C1-build.log"})
            self.assertIsNone(bundle.testzip())
        self.assertEqual((self.root / "evidence.zip.sha256").read_text().split()[0],
                         hashlib.sha256(archive.read_bytes()).hexdigest())
        with self.assertRaises(FileExistsError):
            qa.pack(self.root, PIN)

    def test_archive_rejects_links_vaults_subdirectories_and_incomplete_forms(self):
        share = self.prepare_share()
        original = (share / "REPORT.md").read_text()
        (share / "linked.txt").symlink_to(self.root / "run.json")
        with self.assertRaises(ValueError):
            qa.pack(self.root, PIN)
        (share / "linked.txt").unlink()
        for name in ("recolo.sqlite3", "model.gguf", ".hidden.txt", "secrets.zip"):
            (share / name).touch()
            with self.assertRaises(ValueError):
                qa.pack(self.root, PIN)
            (share / name).unlink()
        with self.assertRaises(ValueError):
            qa.pack(self.root, "7" * 40)
        (share / "REPORT.md").write_text(PIN + " @DECISION@")
        with self.assertRaises(ValueError):
            qa.pack(self.root, PIN)
        (share / "REPORT.md").write_text(original)
        (share / "nested.md").mkdir()
        with self.assertRaises(ValueError):
            qa.pack(self.root, PIN)
        self.assertFalse((self.root / "evidence.zip").exists())


if __name__ == "__main__":
    unittest.main()
