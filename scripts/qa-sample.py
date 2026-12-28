#!/usr/bin/env python3
"""Build a fresh, synthetic GUI sample from the recovery drill, or compare a backup read-only."""
from argparse import ArgumentParser
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
SOUNDS = ("check.wav", "check.mp3", "check.m4a", "check.flac", "check.opus", "broken.wav")
DECKS = ("QA", "QA::A", "QA::B", "输入练习", "音频检查", "长列表",
         "长列表::中文长标题 · 键盘与页面切换 · Long deck name for narrow layouts")
TYPED = "01900000-0000-7000-8000-000000000004"
BASE = 1704110400000  # 2024-01-01 12:00 UTC
DAY = 86400000


def scan(folder, prefix=""):
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("missing directory or unexpected link")
    result = {}
    for entry in folder.iterdir():
        if entry.is_symlink():
            raise ValueError("unexpected symbolic link")
        key = prefix + entry.name
        if entry.is_dir():
            result.update(scan(entry, key + "/"))
        elif entry.is_file():
            h = sha256()
            count = 0
            with entry.open("rb") as stream:
                for block in iter(lambda: stream.read(131072), b""):
                    h.update(block)
                    count += len(block)
            result[key] = (count, h.hexdigest())
        else:
            raise ValueError("unexpected non-regular file")
    return result


def index(items):
    result = {item["path"]: (item["bytes"], item["sha256"]) for item in items}
    if len(items) != len(result):
        raise ValueError("duplicate manifest paths")
    return result


def compare(name, actual, expected):
    diff = sum(actual.get(k) != expected.get(k) for k in actual.keys() | expected.keys())
    print(name, "files", len(actual), "bytes", sum(v[0] for v in actual.values()), "differences", diff)
    return diff


def verify(backup, vaults):
    file = backup / "backup.json"
    if backup.is_symlink() or file.is_symlink() or not file.is_file():
        raise ValueError("expected a regular backup.json")
    data = json.loads(file.read_bytes())
    if data["format"] != "recolo.full" or data["version"] != 1:
        raise ValueError("unexpected format or version")
    records, media = index(data["records"]), index(data["media"])
    if "snapshot.json" not in records or not media:
        raise ValueError("the diagnostic sample requires records and media")
    # Never open paths supplied by the manifest. Only compare its keys against actual directory entries.
    errors = compare("records", scan(backup / "records"), records)
    errors += compare("backup-media", scan(backup / "media", "media/"), media)
    for i, vault in enumerate(vaults, 1):
        if vault.is_symlink():
            raise ValueError("unexpected link to vault")
        errors += compare(f"vault-{i}", scan(vault / "media", "media/"), media)
    if errors:
        raise ValueError("file inventory or content differs")


def uid(number):
    return f"018fdb70-a131-707a-8380-{number:012x}"


def encoded(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def create_media(media):
    media.mkdir()
    for name in SOUNDS[:-1]:
        shutil.copyfile(ROOT / "tests/audio" / name, media / name)
    (media / SOUNDS[-1]).write_bytes(b"intentionally invalid for playback")
    for name, data in (("甲/same.bin", b"A"), ("乙/same.bin", b"B"), ("空文件.bin", b""),
                       ("样本/嵌套/large.bin", bytes(range(256)) * 65536), ("未引用.txt", "离线测试\n".encode())):
        target = media / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as file:
            file.write(data)


def populate(db, ref):
    # Only the schema, built-in note types and FSRS defaults from the synthetic writer.
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA journal_mode=WAL")
    for sql, in ref.execute("SELECT sql FROM sqlite_schema WHERE type IN ('table','index') "
                            "AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC"):
        db.execute(sql)
    at = BASE + DAY * 70
    db.executemany("INSERT INTO meta VALUES(?,?)", [(key, str(value)) for key, value in {
        "schema_version": 2, "vault_uid": uid(1), "device_uid": uid(2), "epoch_day_utc": 19723,
        "day_rollover_hour": 4, "active_scheduler_json": '{"kind":"fsrs7"}', "hlc_last_ms": at + 30000,
        "hlc_last_counter": 0}.items()])
    params = ref.execute("SELECT fsrs7_params_json FROM presets WHERE name='Drill'").fetchone()[0]
    db.execute("INSERT INTO presets VALUES(1,?,'QA',0.9,?,1,48,36500,?,NULL)", (uid(3), params, BASE))
    for table in ("note_types", "note_type_fields", "note_type_templates"):
        for row in ref.execute("SELECT * FROM " + table):
            row = list(row)
            if table == "note_types":
                row[-2] = BASE
            db.execute("INSERT INTO " + table + " VALUES(" + ",".join("?" * len(row)) + ")", row)
    db.execute("INSERT INTO note_types(uid,name,kind,css,sort_field_ord,updated_at_ms) "
               "VALUES (?,'输入练习','normal','',0,?)", (TYPED, BASE))
    db.executemany("INSERT INTO note_type_fields(note_type_uid,ord,name,sticky,rtl,plain_text) "
                   "VALUES(?,?,?,0,0,0)", [(TYPED, i, name) for i, name in enumerate(("Front", "Back", "Extra"))])
    db.execute("INSERT INTO note_type_templates(note_type_uid,ord,name,qfmt,afmt) "
               "VALUES(?,0,'输入答案','{{Front}}<br>{{type:Back}}',"
               "'{{FrontSide}}<hr id=answer>{{type:Back}}')", (TYPED,))
    for d, path in enumerate(DECKS):
        parent = 0 if d in (1, 2) else (5 if d == 6 else None)
        db.execute("INSERT INTO decks VALUES(NULL,?,?,?,?,?,?,20,200,0,?,NULL)", (
            uid(10+d), uid(10+parent) if parent is not None else None, path, path.split("::")[-1],
            int(parent is not None), uid(3), BASE))

    for i in range(132):
        # Each QA child has two due and four new cards. Separate groups keep typed and audio checks repeatable.
        d = i // 6 + 1 if i < 24 else 6
        review = (i % 6 < 2) if i < 12 else (24 <= i < 44)
        deck, note, card = uid(10 + d), uid(1000 + i), uid(2000 + i)
        group = DECKS[d].split("::")[-1] if d != 6 else "长列表"
        cloze = d == 6 and i % 4 == 0
        caption = f"{group} {i+1:03d} · " + ("复习" if review else "新卡")
        front = caption + ("　{{c1::记忆::提示}}与公式 $x^2+1$" if cloze else "　中文与 English · $R(t)$")
        back = f"仅在答案中出现 · QA-{i+1:03d}"
        extra = "" if cloze else "编辑、保存、返回，再次打开。"
        refs = []
        if d == 3:
            front, back = f"请直接输入 ab 3 · 第 {i-11} 题", "ab 3"
        if d == 4:
            name = SOUNDS[i % 6]
            front, back, refs = f"音频检查 · {name}", f"[sound:{name}]", ["media/" + name]
        tags = encoded(["qa", group, "review" if review else "new"])
        fields = encoded([front, back] if cloze else [front, back, extra])
        kind = TYPED if d == 3 else "01900000-0000-7000-8000-00000000000" + ("3" if cloze else "1")
        db.execute("INSERT INTO notes VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,NULL)", (
            note, deck, "cloze" if cloze else "basic", front, back, extra, tags, encoded(refs),
            (front + " " + back + " " + extra).lower(), kind, fields, BASE+i, BASE+i))
        ts = at + i * 100
        due = ts + 4 * DAY if review else 0
        db.execute("""INSERT INTO cards(uid,note_uid,deck_uid,ordinal,state,due_at_ms,due_day,first_review_day,
                      last_review_ms,last_review_day,review_count,buried_until_day,fsrs_s,fsrs_s_fast,fsrs_d,
                      fsrs_due_at_ms,updated_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,-1,?,?,?,?,?)""",
                   (card, note, deck, int(cloze), 2 if review else 0, due, 74 if review else 0,
                    70 if review else None, ts if review else None, 70 if review else None, int(review),
                    4.2 if review else None, 4.2 if review else None, 5.1 if review else None, due, ts))
        if review:
            db.execute("INSERT INTO review_events VALUES(NULL,?,?,?,0,?,?,?,?,?,70,1200,3,0,1,NULL,NULL,'fsrs7',NULL,1)",
                       (uid(3000+i), uid(2), ts, card, note, deck, uid(3), ts))


def create(binary, drills, out):
    out = out.absolute()
    if drills.is_symlink() or out.parent.resolve() != out.parent or out.name in ("", ".", ".."):
        raise ValueError("choose a fresh, local output and an existing synthetic drill directory")
    seeds = sorted(drills.resolve(strict=True).glob("drill-*/vault"))
    if not seeds:
        raise ValueError("run scripts/check-crash-recovery.py first")
    seed = seeds[0]
    marker, database = seed / "recolo-drill-v1", seed / "recolo.sqlite3"
    if (any(p.is_symlink() for p in (seed.parent, seed, marker, database))
            or marker.read_bytes() != b"synthetic" or not database.is_file()):
        raise ValueError("expected the marked synthetic recovery vault")
    binary = binary.resolve(strict=True)
    out.mkdir(mode=0o700, exist_ok=False)
    vault = out / "vault"
    vault.mkdir()
    create_media(vault / "media")
    (vault / "recolo-drill-v1").write_bytes(b"synthetic")
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as ref, \
            closing(sqlite3.connect(vault / "recolo.sqlite3")) as db, db:
        if not ref.execute("SELECT 1 FROM review_events WHERE event_uid='drill-0'").fetchone():
            raise ValueError("expected the synthetic drill schema")
        populate(db, ref)
    for command in ("--drill-backup", "--drill-restore"):
        subprocess.run([binary, command, out], check=True, timeout=120)
    restored = out / "restored"
    verify(out / "backup", (vault, restored))
    with closing(sqlite3.connect((restored / "recolo.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
        counts = [db.execute("SELECT count(*) FROM " + table).fetchone()[0]
                  for table in ("decks", "notes", "cards", "review_events")]
        if (counts != [7, 132, 132, 24] or db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
                or db.execute("PRAGMA foreign_key_check").fetchone() is not None):
            raise ValueError("unexpected restored sample")
    print("Sample verified: 7 decks, 132 notes, 132 cards, 24 historical reviews. GUI vault: sample/restored")


def main():
    parser = ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("create", help="create a new synthetic sample and round-trip it through the app")
    setup.add_argument("binary", type=Path)
    setup.add_argument("drills", type=Path, help="output of check-crash-recovery.py")
    setup.add_argument("out", type=Path, help="new sample folder")
    check = commands.add_parser("check", help="read-only file comparison, paths relative to each root")
    check.add_argument("backup", type=Path)
    check.add_argument("vaults", nargs="*", type=Path)
    args = parser.parse_args()
    if args.command == "create":
        create(args.binary, args.drills, args.out)
    else:
        verify(args.backup, args.vaults)


if __name__ == "__main__":
    try:
        main()
    except (KeyError, TypeError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as exc:
        sys.exit(f"Sample check failed: {exc}")
