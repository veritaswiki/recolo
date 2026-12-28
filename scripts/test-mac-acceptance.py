"""Portable guardrail tests for the Mac QA handoff. These do not execute Layer C."""

from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import hashlib
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile


spec = spec_from_file_location("acceptance", Path(__file__).with_name("mac-acceptance.py"))
qa = module_from_spec(spec)
spec.loader.exec_module(qa)
PIN = "3" * 40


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

    def test_non_mac_cannot_be_overridden(self):
        with patch.object(qa.platform, "system", return_value="Linux"), patch.object(qa, "run") as run, \
             patch.object(qa, "check_revision"), patch.object(qa, "ROOT", self.root), \
             patch.object(sys, "argv", ["qa", "run", "--expect", PIN, "--physical-mac",
                                       "--out", str(self.root / "build/test")]), redirect_stdout(StringIO()) as log:
            self.assertEqual(qa.main(), 2)
            self.assertIn("Layer C: NOT RUN (Linux Orb)", log.getvalue())
            run.assert_not_called()

    def test_vm_and_translation_signals(self):
        answers = {"hw.model": "VirtualMac2,1", "sysctl.proc_translated": "1", "-productVersion": "15.0",
                   "kern.hv_vmm_present": "1", "machdep.cpu.brand_string": "Apple M1"}
        with patch.object(qa.platform, "system", return_value="Darwin"), \
             patch.object(qa.platform, "machine", return_value="arm64"), patch.object(qa, "apfs", return_value=False), \
             patch.object(qa, "query", side_effect=lambda *args: answers.get(args[-1], "test")):
            _, reasons = qa.probe()
            self.assertIn("unknown hardware or VM detected", reasons)
            self.assertIn("native Apple Silicon required", reasons)
            self.assertIn("APFS not verified", reasons)

    def test_disk_probe_rejects_disk_images_and_non_apfs(self):
        for kind, protocol, expected in (("apfs", "Apple Fabric", True), ("hfs", "USB", False),
                                         ("apfs", "Disk Image", False)):
            df = b"Filesystem ...\n/dev/disk1s2 123 234 ..."
            info = qa.plistlib.dumps({"FilesystemType": kind, "BusProtocol": protocol})
            with patch.object(qa, "output", side_effect=[df, info]):
                self.assertIs(qa.apfs(), expected)
        with patch.object(qa, "output", return_value=b""):
            self.assertFalse(qa.apfs())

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

    def test_both_suites_need_the_whole_summary(self):
        log = self.root / "tests.log"
        self.assertFalse(qa.full_suite(log))
        ok = "ok listed=0 picked=173 executed=173 passed=173 failed=0 skipped=0 refused=0"
        for bad in ("", "ok", ok.replace("173", "0"), ok.replace("173", "172"), ok.replace("passed=173", ""),
                    ok.replace("skipped=0", "skipped=1"), ok.replace("refused=0", "refused=1"), ok + "\nerror"):
            log.write_text(bad)
            self.assertFalse(qa.full_suite(log))
        log.write_text(f"detail\n{ok}\n")
        self.assertTrue(qa.full_suite(log))

    def prepare_share(self):
        share = self.root / "share"
        share.mkdir()
        (share / "REPORT.md").write_text("**结论　HOLD** " + PIN)
        (self.root / "run.json").write_text(json.dumps({"revision": PIN}))
        return share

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
        (share / "REPORT.md").write_text("**结论　HOLD** " + PIN)
        (share / "nested.md").mkdir()
        with self.assertRaises(ValueError):
            qa.pack(self.root, PIN)
        self.assertFalse((self.root / "evidence.zip").exists())


if __name__ == "__main__":
    unittest.main()
