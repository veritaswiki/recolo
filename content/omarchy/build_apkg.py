#!/usr/bin/env python3
"""Build a reproducible Anki/Recolo .apkg study deck from cards.json.

Uses only the Python standard library so anyone can rebuild omarchy-zh.apkg
without external dependencies.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import tempfile
import zipfile
from collections import Counter
from pathlib import Path

BASIC_MODEL_ID = 1700001000001
CLOZE_MODEL_ID = 1700001000002
FIXED_EPOCH_SEC = 1767312000  # 2026-01-02T00:00:00Z (deterministic, <= now)
FIXED_ZIP_TIME = (2027, 1, 2, 0, 0, 0)

CLOZE_RE = re.compile(r"\{\{c([1-9]\d{0,3})::")
MATH_PAIR_RE = re.compile(r"\$[^\n$]+\$")
INLINE_CODE_SPLIT_RE = re.compile(r"(`[^`\n]+`)")
BOLD_STAR_RE = re.compile(r"\*\*([^*\n]+)\*\*")
ITALIC_UNDER_RE = re.compile(r"(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])")
MD_LINK_RE = re.compile(r"\[[^\]]+\]\(https?://[^)]+\)")
ANGLE_TAG_RE = re.compile(r"<[^\s<>][^<>]*>")


def format_field_html(text: str) -> str:
    """Convert inline Markdown (`code`, **bold**, _italic_, newlines) to safe HTML.

    Recolo native, Recolo cloud, and desktop Anki all preserve <code>, <strong>,
    <em>, and <br> cleanly without leaking raw Markdown delimiters.
    """
    parts = INLINE_CODE_SPLIT_RE.split(text.strip())
    out: list[str] = []
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            out.append(f"<code>{part[1:-1]}</code>")
        else:
            seg = BOLD_STAR_RE.sub(r"<strong>\1</strong>", part)
            seg = ITALIC_UNDER_RE.sub(r"<em>\1</em>", seg)
            out.append(seg.replace("\n", "<br>"))
    rendered = "".join(out)
    # Guard against leftover raw Markdown syntax leaking into rendered cards.
    if "`" in rendered or "**" in rendered or MD_LINK_RE.search(rendered):
        raise ValueError(f"Unconverted Markdown syntax remained after formatting: {rendered!r}")
    return rendered

SCHEMA_SQL = """
CREATE TABLE col(
    id INTEGER PRIMARY KEY,
    crt INTEGER,
    mod INTEGER,
    scm INTEGER,
    ver INTEGER,
    dty INTEGER,
    usn INTEGER,
    ls INTEGER,
    conf TEXT,
    models TEXT,
    decks TEXT,
    dconf TEXT,
    tags TEXT
);
CREATE TABLE notes(
    id INTEGER PRIMARY KEY,
    guid TEXT,
    mid INTEGER,
    mod INTEGER,
    usn INTEGER,
    tags TEXT,
    flds TEXT,
    sfld TEXT,
    csum INTEGER,
    flags INTEGER,
    data TEXT
);
CREATE TABLE cards(
    id INTEGER PRIMARY KEY,
    nid INTEGER,
    did INTEGER,
    ord INTEGER,
    mod INTEGER,
    usn INTEGER,
    type INTEGER,
    queue INTEGER,
    due INTEGER,
    ivl INTEGER,
    factor INTEGER,
    reps INTEGER,
    lapses INTEGER,
    left INTEGER,
    odue INTEGER,
    odid INTEGER,
    flags INTEGER,
    data TEXT
);
CREATE TABLE revlog(
    id INTEGER PRIMARY KEY,
    cid INTEGER,
    usn INTEGER,
    ease INTEGER,
    ivl INTEGER,
    lastIvl INTEGER,
    factor INTEGER,
    time INTEGER,
    type INTEGER
);
CREATE TABLE graves(usn INTEGER, oid INTEGER, type INTEGER);
"""


def stable_guid(card_id: str) -> str:
    digest = hashlib.sha256(f"recolo:omarchy-zh:{card_id}".encode("utf-8")).hexdigest()[:12]
    return f"omarchy-{digest}"


def stable_int_id(namespace: str, key: str, used: set[int]) -> int:
    # Keep deterministic IDs in a safe Anki/Recolo millisecond-like integer range <= FIXED_EPOCH_SEC * 1000.
    base = 1700000000000
    span = 60000000000
    n = int(hashlib.sha256(f"{namespace}:{key}".encode("utf-8")).hexdigest()[:12], 16)
    candidate = base + (n % span)
    while candidate in used:
        candidate += 1
    used.add(candidate)
    return candidate


def strip_plain(text: str) -> str:
    # Plain sort field matching Anki/Recolo expectations.
    cleaned = re.sub(r"\{\{c\d+::(.*?)(?:::[^}]*)?\}\}", r"\1", text)
    cleaned = re.sub(r"<[^>]{1,1024}>|[`*#]", "", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def field_checksum(sfld: str) -> int:
    return int(hashlib.sha1(sfld.encode("utf-8")).hexdigest()[:8], 16)


def cloze_ordinals(text: str) -> list[int]:
    return sorted({int(m.group(1)) for m in CLOZE_RE.finditer(text)})


def validate_deck(data: dict) -> list[dict]:
    deck_root = data.get("deck_root", "").strip()
    if not deck_root:
        raise ValueError("Missing non-empty 'deck_root'")
    cards = data.get("cards")
    if not isinstance(cards, list) or not cards:
        raise ValueError("Missing non-empty 'cards' list")

    seen_ids: set[str] = set()
    seen_guids: set[str] = set()
    errors: list[str] = []

    for idx, card in enumerate(cards):
        cid = card.get("id", "")
        ctype = card.get("type", "")
        chapter = card.get("chapter", "").strip()
        tags = card.get("tags", [])
        front = card.get("front", "")
        back = card.get("back", "")
        source_url = card.get("source_url", "").strip()

        if not cid or cid in seen_ids:
            errors.append(f"[{idx}] invalid or duplicate id: {cid!r}")
        seen_ids.add(cid)

        guid = stable_guid(cid)
        if guid in seen_guids:
            errors.append(f"[{cid}] GUID collision: {guid}")
        seen_guids.add(guid)

        if ctype not in ("basic", "cloze"):
            errors.append(f"[{cid}] invalid type: {ctype!r}")
        if not chapter:
            errors.append(f"[{cid}] missing chapter")
        if not isinstance(tags, list) or "omarchy" not in tags or len(tags) < 2:
            errors.append(f"[{cid}] tags must include 'omarchy' and chapter tag: {tags!r}")
        if any(not isinstance(t, str) or not t or " " in t for t in tags):
            errors.append(f"[{cid}] invalid whitespace/empty tag: {tags!r}")
        if not isinstance(front, str) or not front.strip():
            errors.append(f"[{cid}] empty front")
        if not isinstance(back, str):
            errors.append(f"[{cid}] back must be a string")
        if ctype == "basic" and not back.strip():
            errors.append(f"[{cid}] basic card has empty back")
        if not source_url.startswith("https://"):
            errors.append(f"[{cid}] invalid source_url: {source_url!r}")

        ords = cloze_ordinals(front)
        if ctype == "cloze":
            if not ords:
                errors.append(f"[{cid}] cloze card missing {{{{cN::...}}}} deletion")
        else:
            if ords:
                errors.append(f"[{cid}] basic card unexpectedly contains cloze syntax")

        for field_name, val in (("front", front), ("back", back)):
            if "\x1f" in val or "\x00" in val:
                errors.append(f"[{cid}] {field_name} contains illegal control character")
            if MATH_PAIR_RE.search(val):
                errors.append(f"[{cid}] {field_name} contains paired '$' which triggers math parsing: {val!r}")
            if ANGLE_TAG_RE.search(val):
                errors.append(f"[{cid}] {field_name} contains raw '<...>' which native HTML sanitizer strips; use '{{placeholder}}': {val!r}")

    if errors:
        raise ValueError("Deck validation failed:\n  " + "\n  ".join(errors[:25]))
    return cards


def build_models() -> dict[str, dict]:
    # Matches Recolo's built-in Basic and Cloze note types for seamless import,
    # while remaining 100% compatible with standard Anki.
    return {
        str(BASIC_MODEL_ID): {
            "id": BASIC_MODEL_ID,
            "name": "Basic",
            "type": 0,
            "mod": FIXED_EPOCH_SEC,
            "usn": 0,
            "sortf": 0,
            "did": 1,
            "css": "",
            "flds": [
                {"name": "Front", "ord": 0, "sticky": False, "rtl": False, "font": "Arial", "size": 20, "media": []},
                {"name": "Back", "ord": 1, "sticky": False, "rtl": False, "font": "Arial", "size": 20, "media": []},
                {"name": "Extra", "ord": 2, "sticky": False, "rtl": False, "font": "Arial", "size": 20, "media": []},
            ],
            "tmpls": [
                {
                    "name": "Card 1",
                    "ord": 0,
                    "qfmt": "{{Front}}",
                    "afmt": '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}{{#Extra}}<div class="extra">{{Extra}}</div>{{/Extra}}',
                    "did": None,
                    "bqfmt": "",
                    "bafmt": "",
                }
            ],
            "tags": [],
            "vers": [],
            "latexPre": "",
            "latexPost": "",
            "req": [[0, "any", [0]]],
        },
        str(CLOZE_MODEL_ID): {
            "id": CLOZE_MODEL_ID,
            "name": "Cloze",
            "type": 1,
            "mod": FIXED_EPOCH_SEC,
            "usn": 0,
            "sortf": 0,
            "did": 1,
            "css": "",
            "flds": [
                {"name": "Text", "ord": 0, "sticky": False, "rtl": False, "font": "Arial", "size": 20, "media": []},
                {"name": "Back Extra", "ord": 1, "sticky": False, "rtl": False, "font": "Arial", "size": 20, "media": []},
            ],
            "tmpls": [
                {
                    "name": "Cloze",
                    "ord": 0,
                    "qfmt": "{{cloze:Text}}",
                    "afmt": "{{cloze:Text}}<br>{{Back Extra}}",
                    "did": None,
                    "bqfmt": "",
                    "bafmt": "",
                }
            ],
            "tags": [],
            "vers": [],
            "latexPre": "",
            "latexPost": "",
            "req": [[0, "any", [0]]],
        },
    }


def make_deck_entry(did: int, name: str) -> dict:
    return {
        "id": did,
        "name": name,
        "mod": FIXED_EPOCH_SEC,
        "usn": 0,
        "desc": "",
        "dyn": 0,
        "collapsed": False,
        "conf": 1,
        "extendNew": 0,
        "extendRev": 0,
        "newToday": [0, 0],
        "revToday": [0, 0],
        "lrnToday": [0, 0],
        "timeToday": [0, 0],
    }


def build_apkg(source_path: Path, output_path: Path) -> dict:
    data = json.loads(source_path.read_text(encoding="utf-8"))
    cards = validate_deck(data)
    deck_root = data["deck_root"].strip()

    chapters_ordered: list[str] = []
    for card in cards:
        ch = card["chapter"].strip()
        if ch not in chapters_ordered:
            chapters_ordered.append(ch)

    decks: dict[str, dict] = {}
    deck_id_by_path: dict[str, int] = {}

    root_id = 1700002000000
    decks[str(root_id)] = make_deck_entry(root_id, deck_root)
    deck_id_by_path[deck_root] = root_id

    for idx, ch in enumerate(chapters_ordered, start=1):
        full_path = f"{deck_root}::{ch}"
        did = root_id + idx
        decks[str(did)] = make_deck_entry(did, full_path)
        deck_id_by_path[full_path] = did

    models = build_models()
    dconf = {
        "1": {
            "id": 1,
            "name": "Default",
            "mod": FIXED_EPOCH_SEC,
            "usn": 0,
            "maxTaken": 60,
            "autoplay": True,
            "timer": 0,
            "replayq": True,
            "new": {"bury": False, "delays": [1, 10], "initialFactor": 2500, "ints": [1, 4, 7], "order": 1, "perDay": 20},
            "rev": {"bury": False, "ease4": 1.3, "ivlFct": 1, "maxIvl": 36500, "perDay": 200, "hardFactor": 1.2},
            "lapse": {"delays": [10], "leechAction": 0, "leechFails": 8, "minInt": 1, "mult": 0},
        }
    }

    used_note_ids: set[int] = set()
    used_card_ids: set[int] = set()
    total_cards = 0
    by_chapter: Counter[str] = Counter()
    by_type: Counter[str] = Counter()

    with tempfile.NamedTemporaryFile(suffix=".anki2", delete=False) as tmp:
        db_path = Path(tmp.name)

    try:
        conn = sqlite3.connect(str(db_path))
        try:
            conn.executescript(SCHEMA_SQL)
            conn.execute(
                "INSERT INTO col VALUES (1,?,?,?,?,0,0,0,?,?,?,?,?)",
                (
                    FIXED_EPOCH_SEC,
                    FIXED_EPOCH_SEC * 1000,
                    FIXED_EPOCH_SEC * 1000,
                    11,
                    "{}",
                    json.dumps(models, ensure_ascii=False, separators=(",", ":")),
                    json.dumps(decks, ensure_ascii=False, separators=(",", ":")),
                    json.dumps(dconf, ensure_ascii=False, separators=(",", ":")),
                    "{}",
                ),
            )

            due_seq = 1
            for card in cards:
                cid_str = card["id"]
                ctype = card["type"]
                ch = card["chapter"].strip()
                did = deck_id_by_path[f"{deck_root}::{ch}"]
                tags_field = " " + " ".join(card["tags"]) + " "
                source_line = f"来源：{card['source_url'].strip()}"

                if ctype == "basic":
                    mid = BASIC_MODEL_ID
                    fields = [
                        format_field_html(card["front"]),
                        format_field_html(card["back"]),
                        source_line,
                    ]
                    card_ords = [0]
                else:
                    mid = CLOZE_MODEL_ID
                    back_text = format_field_html(card["back"]) if card["back"].strip() else ""
                    back_extra = f"{back_text}<br><br>{source_line}" if back_text else source_line
                    fields = [format_field_html(card["front"]), back_extra]
                    card_ords = [n - 1 for n in cloze_ordinals(card["front"])]

                sfld = strip_plain(fields[0])
                nid = stable_int_id("note", cid_str, used_note_ids)
                guid = stable_guid(cid_str)

                conn.execute(
                    "INSERT INTO notes VALUES (?,?,?,?,0,?,?,?,?,0,?)",
                    (
                        nid,
                        guid,
                        mid,
                        FIXED_EPOCH_SEC,
                        tags_field,
                        "\x1f".join(fields),
                        sfld,
                        field_checksum(sfld),
                        "",
                    ),
                )

                for ord_val in card_ords:
                    card_id = stable_int_id("card", f"{cid_str}:{ord_val}", used_card_ids)
                    conn.execute(
                        "INSERT INTO cards VALUES (?,?,?,?,?,0,0,0,?,0,2500,0,0,0,0,0,0,?)",
                        (card_id, nid, did, ord_val, FIXED_EPOCH_SEC, due_seq, ""),
                    )
                    due_seq += 1
                    total_cards += 1

                by_chapter[ch] += 1
                by_type[ctype] += 1

            conn.commit()
        finally:
            conn.close()

        db_bytes = db_path.read_bytes()
    finally:
        db_path.unlink(missing_ok=True)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for arcname, payload in (("collection.anki2", db_bytes), ("media", b"{}")):
            info = zipfile.ZipInfo(arcname, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, payload)

    return {
        "notes": len(cards),
        "cards": total_cards,
        "decks": len(decks),
        "by_type": dict(by_type),
        "by_chapter": {ch: by_chapter[ch] for ch in chapters_ordered},
        "output_bytes": output_path.stat().st_size,
        "sha256": hashlib.sha256(output_path.read_bytes()).hexdigest(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build omarchy-zh.apkg from cards.json")
    default_dir = Path(__file__).resolve().parent
    parser.add_argument("--input", type=Path, default=default_dir / "cards.json", help="Path to cards.json")
    parser.add_argument("--output", type=Path, default=default_dir / "omarchy-zh.apkg", help="Output .apkg path")
    args = parser.parse_args()

    summary = build_apkg(args.input, args.output)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
