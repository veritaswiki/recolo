#!/usr/bin/env python3
"""Sign and verify Recolo's Sparkle 2 feed. Private seed enters on stdin only."""
import argparse
import base64
from datetime import datetime, timezone
from email.utils import format_datetime
import hashlib
from pathlib import Path
import plistlib
import re
import sys
import xml.etree.ElementTree as ET

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

ROOT = Path(__file__).resolve().parents[1]
PLIST = ROOT / "packaging/macos/Info.plist.in"
RELEASES = "https://github.com/veritaswiki/recolo/releases"
NAMESPACE = "http://www.andymatuschak.org/xml-namespaces/sparkle"
NS = "{" + NAMESPACE + "}"
ET.register_namespace("sparkle", NAMESPACE)
PREFIX = b"<!-- sparkle-signatures:\n"
TRAILER = re.compile(rb"edSignature: ([A-Za-z0-9+/]{86}==)\nlength: ([0-9]+)\n-->\n")
VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def config():
    info = plistlib.loads(PLIST.read_bytes())
    require(info["CFBundleIdentifier"] == "org.veritaswiki.recolo", "unexpected app identifier")
    require(info["SUFeedURL"] == RELEASES + "/latest/download/appcast.xml", "wrong release feed")
    for flag in ("SURequireSignedFeed", "SURequireFeedBundleIdentifier", "SUVerifyUpdateBeforeExtraction"):
        require(info[flag] is True, "missing security setting " + flag)
    for flag in ("SUAllowsPackageUpdates", "SUAllowsAutomaticUpdates", "SUAutomaticallyUpdate", "SUSendProfileInfo"):
        require(info[flag] is False, "unexpected updater policy " + flag)
    require(info["SUEnableAutomaticChecks"] is True and info["SUScheduledCheckInterval"] == 86400,
            "expected daily update checks")
    public_key(info)
    return info


def public_key(info):
    return Ed25519PublicKey.from_public_bytes(base64.b64decode(info["SUPublicEDKey"], validate=True))


def read_signer(info):
    require(not sys.stdin.isatty(), "pipe a private Sparkle seed on stdin")
    seed = base64.b64decode(sys.stdin.buffer.read(256).strip(), validate=True)
    signer = Ed25519PrivateKey.from_private_bytes(seed)
    require(signer.public_key().public_bytes_raw() == public_key(info).public_bytes_raw(),
            "signing key does not match Recolo's bundled update key")
    return signer


def check_archive(path, version):
    require(VERSION.fullmatch(version), "a three-part stable version is required")
    require(path.name == f"Recolo-{version}-arm64.dmg", "archive name does not match the release")
    checksum = path.with_suffix(".dmg.sha256")
    require(all(p.is_file() and not p.is_symlink() for p in (path, checksum)), "expected regular release files")
    data = path.read_bytes()
    require(len(data) >= 512 and data[-512:-508] == b"koly", "missing Apple disk image footer")
    expected = hashlib.sha256(data).hexdigest() + "  " + path.name + "\n"
    require(checksum.read_bytes() == expected.encode(), "checksum or file name mismatch")
    return data


def signature(signer, data):
    return base64.b64encode(signer.sign(data)).decode("ascii")


def make_feed(info, version, archive, data, signer, summary):
    require(0 < len(summary.strip()) <= 4000, "update summary must contain 1 to 4000 characters")
    root = ET.Element("rss", version="2.0")
    channel = ET.SubElement(root, "channel")
    ET.SubElement(channel, "title").text = "Recolo"
    ET.SubElement(channel, NS + "bundleIdentifier").text = info["CFBundleIdentifier"]
    item = ET.SubElement(channel, "item")
    ET.SubElement(item, "title").text = "Recolo " + version
    ET.SubElement(item, "pubDate").text = format_datetime(datetime.now(timezone.utc), usegmt=True)
    ET.SubElement(item, NS + "version").text = version
    ET.SubElement(item, NS + "shortVersionString").text = version
    ET.SubElement(item, NS + "minimumSystemVersion").text = info["LSMinimumSystemVersion"]
    ET.SubElement(item, "description", {NS + "format": "plain-text"}).text = summary.strip()
    ET.SubElement(item, "enclosure", {
        "url": f"{RELEASES}/download/v{version}/{archive.name}",
        "length": str(len(data)), "type": "application/octet-stream",
        NS + "edSignature": signature(signer, data),
    })
    ET.indent(root, space="  ")
    xml = ET.tostring(root, encoding="utf-8", xml_declaration=True) + b"\n"
    # Sparkle 2.11 sign_update / SPUExtractSignedFeed sign all bytes before
    # the trailing signature comment, including the final newline.
    tail = f"edSignature: {signature(signer, xml)}\nlength: {len(xml)}\n-->\n"
    return xml + PREFIX + tail.encode("ascii")


def verify_feed(info, version, archive, data, feed):
    key = public_key(info)
    require(len(feed) <= 65536, "oversized feed")
    xml, separator, suffix = feed.partition(PREFIX)
    trailer = TRAILER.fullmatch(suffix)
    require(separator and trailer and int(trailer[2]) == len(xml), "invalid signed feed trailer")
    key.verify(base64.b64decode(trailer[1], validate=True), xml)
    root = ET.fromstring(xml)
    channels = root.findall("channel")
    require(root.tag == "rss" and len(channels) == 1, "expected one RSS channel")
    channel = channels[0]
    require(len(channel.findall(NS + "bundleIdentifier")) == 1 and
            channel.findtext(NS + "bundleIdentifier") == info["CFBundleIdentifier"], "wrong app identifier")
    items = channel.findall("item")
    require(len(items) == 1 and items[0].findtext(NS + "version") == version, "wrong update version")
    item = items[0]
    require(item.findtext(NS + "shortVersionString") == version, "wrong display version")
    require(item.findtext(NS + "minimumSystemVersion") == info["LSMinimumSystemVersion"], "wrong minimum OS")
    assets = item.findall("enclosure")
    require(len(assets) == 1, "expected exactly one update")
    asset = assets[0]
    require(asset.get("url") == f"{RELEASES}/download/v{version}/{archive.name}", "wrong download URL")
    require(asset.get("length") == str(len(data)), "wrong update length")
    key.verify(base64.b64decode(asset.get(NS + "edSignature", ""), validate=True), data)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("action", choices=["sign", "verify", "check-key"])
    ap.add_argument("version", nargs="?")
    ap.add_argument("archive", type=Path, nargs="?")
    ap.add_argument("--summary", type=Path, help="Plain-text, signed release notes")
    args = ap.parse_args()
    info = config()
    if args.action == "check-key":
        read_signer(info)
        print("Key matches the bundled Recolo public key")
        return
    if not args.version or not args.archive:
        ap.error("sign and verify require VERSION and ARCHIVE")
    path = args.archive
    data = check_archive(path, args.version)
    output = path.with_name("appcast.xml")
    if args.action == "sign":
        signer = read_signer(info)
        summary = args.summary.read_text(encoding="utf-8") if args.summary else "Recolo " + args.version
        feed = make_feed(info, args.version, path, data, signer, summary)
        verify_feed(info, args.version, path, data, feed)
        with output.open("xb") as out:
            out.write(feed)
    verify_feed(info, args.version, path, data, output.read_bytes())
    print("Verified SHA-256, Sparkle Ed25519 archive and signed appcast for Recolo " + args.version)


if __name__ == "__main__":
    try:
        main()
    except InvalidSignature:
        sys.exit("Update signature rejected")
    except (ValueError, OSError, KeyError, ET.ParseError) as error:
        sys.exit("Cannot process update: " + str(error))
