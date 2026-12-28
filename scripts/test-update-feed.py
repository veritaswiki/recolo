#!/usr/bin/env python3
"""Exercise update verification using a new, throwaway key in each test."""
import argparse
import base64
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import update_feed as feed

SPARKLE_TOOL = None


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.version = "1.2.3"
        self.image = Path(temp.name) / "Recolo-1.2.3-arm64.dmg"
        self.data = b"fixture" + b"koly" + bytes(508)
        self.image.write_bytes(self.data)
        self.checksum = self.image.with_suffix(".dmg.sha256")
        self.checksum.write_text(f"{hashlib.sha256(self.data).hexdigest()}  {self.image.name}\n")
        self.signer = feed.Ed25519PrivateKey.generate()
        self.info = feed.config()
        self.info["SUPublicEDKey"] = base64.b64encode(self.signer.public_key().public_bytes_raw())
        self.xml = feed.make_feed(self.info, self.version, self.image, self.data, self.signer,
                                  "可离线学习。 < & >\nCheck for updates.")
        self.output = self.image.with_name("appcast.xml")

    def verify(self, xml, data=None):
        feed.verify_feed(self.info, self.version, self.image, self.data if data is None else data, xml)

    def test_round_trip(self):
        self.assertEqual(feed.check_archive(self.image, self.version), self.data)
        self.verify(self.xml)
        channel = feed.ET.fromstring(self.xml).find("channel")
        self.assertEqual(channel.findtext("item/description"), "可离线学习。 < & >\nCheck for updates.")
        self.assertIn(b"/releases/download/v1.2.3/Recolo-1.2.3-arm64.dmg", self.xml)

    def test_archive_content_change_even_with_matching_checksum(self):
        changed = b"x" + self.data[1:]
        self.image.write_bytes(changed)
        with self.assertRaisesRegex(ValueError, "checksum"):
            feed.check_archive(self.image, self.version)
        self.checksum.write_text(f"{hashlib.sha256(changed).hexdigest()}  {self.image.name}\n")
        with self.assertRaises(feed.InvalidSignature):
            self.verify(self.xml, feed.check_archive(self.image, self.version))

    def test_incomplete_or_substituted_artifact(self):
        self.image.write_bytes(self.data[:-1])
        with self.assertRaisesRegex(ValueError, "footer"):
            feed.check_archive(self.image, self.version)
        self.image.unlink()
        self.image.symlink_to(self.checksum)
        with self.assertRaisesRegex(ValueError, "regular"):
            feed.check_archive(self.image, self.version)
        self.checksum.unlink()
        with self.assertRaises(ValueError):
            feed.check_archive(self.image, self.version)

    def test_inconsistent_version(self):
        for version in ("v1.2.3", "1.2.3-beta", "1.2.2", "1.02.3", "1/2/3"):
            with self.subTest(version=version), self.assertRaises(ValueError):
                feed.check_archive(self.image, version)

    def test_feed_corruption(self):
        xml = self.xml.partition(feed.PREFIX)[0]
        for modified in (self.xml.replace(b"Check", b"check"), xml, self.xml.replace(b"length: ", b"length: 1"),
                         self.xml[:-1], self.xml + b"\n", self.xml * 2):
            with self.assertRaises((ValueError, feed.InvalidSignature)):
                self.verify(modified)

    def test_even_signed_misdirected_feeds_are_rejected(self):
        content = self.xml.partition(feed.PREFIX)[0]
        for old, new in (
            (b"org.veritaswiki.recolo", b"org.other.app"),
            (b"1.2.3", b"1.2.4"),
            (b"github.com", b"other.example"),
            (b"15.0", b"16.0"),
            (f'length="{len(self.data)}"'.encode(), b'length="0"'),
            (b"sparkle:edSignature", b"otherSignature"),
            (b"</channel>", b"<item/></channel>"),
        ):
            with self.subTest(old=old):
                changed = content.replace(old, new)
                self.assertNotEqual(content, changed)
                trailer = f"edSignature: {feed.signature(self.signer, changed)}\nlength: {len(changed)}\n-->\n"
                with self.assertRaises((ValueError, feed.InvalidSignature)):
                    self.verify(changed + feed.PREFIX + trailer.encode())

    def test_no_untrusted_signer_can_publish(self):
        self.info["SUPublicEDKey"] = feed.config()["SUPublicEDKey"]
        with self.assertRaises(feed.InvalidSignature):
            self.verify(self.xml)
        key = base64.b64encode(self.signer.private_bytes_raw())
        result = subprocess.run([sys.executable, "-B", str(feed.__file__), "sign", self.version, str(self.image)],
                                input=key, capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"does not match", result.stderr)
        self.assertNotIn(key, result.stderr + result.stdout)
        self.assertFalse(self.output.exists())

    def test_official_sparkle_tool(self):
        if SPARKLE_TOOL is None:
            self.skipTest("sign_update runs on macOS only")
        self.output.write_bytes(self.xml)
        signature = feed.ET.fromstring(self.xml).find("channel/item/enclosure").get(feed.NS + "edSignature")
        for args in ([self.image, signature], [self.output]):
            subprocess.run([SPARKLE_TOOL, "--ed-key-file", "-", "--verify", *args],
                           input=base64.b64encode(self.signer.private_bytes_raw()) + b"\n", check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sparkle-tool", type=Path, help="Path to the macOS SDK bin/sign_update executable")
    SPARKLE_TOOL = parser.parse_args().sparkle_tool
    unittest.main(argv=[sys.argv[0]], verbosity=2)
