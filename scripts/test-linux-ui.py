#!/usr/bin/env python3
"""Exercise Recolo with X11 events in a private Xvfb, using disposable vaults only."""
from __future__ import annotations

import argparse
from contextlib import contextmanager, closing
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageChops

SIZES = ((520, 440), (640, 480), (800, 600), (1080, 720), (1440, 900), (1920, 1080))
FIRST = "外语::日语"
QUESTION = "窓を開けてください 是什么意思？"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def wait_for(test, message, timeout=8.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = test()
        if value:
            return value
        time.sleep(0.09)
    raise RuntimeError(message)


def xdo(*commands, check=True):
    result = subprocess.run(["xdotool", *map(str, commands)], check=check,
                            timeout=8, stdout=subprocess.PIPE, text=True)
    return result.stdout.strip()


def windows(title="^Recolo$"):
    return xdo("search", "--onlyvisible", "--name", title, check=False).splitlines()


def key(*keys):
    xdo("key", "--delay", 65, *keys)
    time.sleep(0.24)


def click(x, y):
    xdo("mousemove", x, y, "click", 1, "mousemove", 1935, 1150)
    time.sleep(0.25)


def hold(chord, seconds=1.25):
    xdo("keydown", chord, "sleep", seconds, "keyup", chord)
    time.sleep(0.25)


def paste(value):
    with subprocess.Popen(["xclip", "-quiet", "-selection", "clipboard", "-in"],
                          stdin=subprocess.PIPE, text=True, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as owner:
        try:
            owner.stdin.write(value)
            owner.stdin.close()
            wait_for(lambda: copied() == value, "clipboard not ready")
            key("ctrl+v")
        finally:
            if owner.poll() is None:
                owner.terminate()


def copied():
    return subprocess.run(["xclip", "-selection", "clipboard", "-out"], text=True,
                          capture_output=True, timeout=4).stdout


def query(vault, statement):
    with closing(sqlite3.connect((vault / "recolo.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
        return db.execute(statement).fetchall()


def events(vault):
    return tuple(query(vault, f"SELECT count(*) FROM {t}")[0][0]
                 for t in ("review_events", "event_retractions"))


def settings(vault):
    rows = query(vault, "SELECT value FROM meta WHERE key='display_preferences_v1'")
    return json.loads(rows[0][0]) if rows else {}


def seed(vault, typed):
    """Extend a note created by the real editor, only while its GUI is closed."""
    with closing(sqlite3.connect(vault / "recolo.sqlite3")) as db, db:
        db.row_factory = sqlite3.Row
        note = dict(db.execute("SELECT * FROM notes").fetchone())
        card = dict(db.execute("SELECT * FROM cards").fetchone())
        if typed:
            uid = "01900000-0000-7000-8000-000000000004"
            db.execute("INSERT INTO note_types(uid,name,kind,css,sort_field_ord,updated_at_ms) "
                       "VALUES (?,'输入练习','normal','',0,?)", (uid, note["created_at_ms"]))
            db.executemany("INSERT INTO note_type_fields(note_type_uid,ord,name,sticky,rtl,plain_text) "
                           "VALUES(?,?,?,0,0,0)", [(uid, i, name) for i, name in enumerate(("Front", "Back", "Extra"))])
            db.execute("INSERT INTO note_type_templates(note_type_uid,ord,name,qfmt,afmt) "
                       "VALUES(?,0,'输入答案','{{Front}}<br>{{type:Back}}',"
                       "'{{FrontSide}}<hr id=answer>{{type:Back}}')", (uid,))
            note["note_type_uid"] = uid

        def insert(table, row):
            db.execute("INSERT INTO " + table + "(" + ",".join(row) + ") VALUES(" +
                       ",".join("?" * len(row)) + ")", tuple(row.values()))

        for i in range(6):
            q = "请输入 ab 3" if typed else f"第 {i+1} 题 · 月球绕地球一周需要多久？"
            a = "ab 3" if typed else "约 27.3 天（恒星月）。"
            note.update(front_md=q, back_md=a, search_norm=q + " " + a,
                        fields_json=json.dumps([q, a, ""], ensure_ascii=False))
            if i == 0:
                db.execute("UPDATE notes SET front_md=:front_md,back_md=:back_md,fields_json=:fields_json,"
                           "search_norm=:search_norm,note_type_uid=:note_type_uid WHERE id=:id", note)
            else:
                note.update(id=i+1, uid=f"01a2bcfd-87c5-7496-931d-0971edf12a{50+i}",
                            created_at_ms=note["created_at_ms"] + 1)
                card.update(id=i+1, uid=f"01a2bcfd-87c5-71f4-9f8e-5bdca5922c{61+i}", note_uid=note["uid"])
                insert("notes", note)
                insert("cards", card)


class Trial:
    def __init__(self, executable, output):
        self.executable = executable
        self.output = output
        self.results = []
        self.window = None

    def passed(self, name, **data):
        item = dict(name=name, **data)
        self.results.append(item)
        print("PASS", json.dumps(item, ensure_ascii=False), flush=True)

    @contextmanager
    def gui(self, vault):
        require(not windows(), "unexpected window before launch")
        with tempfile.TemporaryFile() as diagnostics:
            proc = subprocess.Popen([self.executable, "--gui", "--vault", vault],
                                    cwd=vault.parent, stdin=subprocess.DEVNULL, stderr=diagnostics)
            try:
                self.window = wait_for(windows, "no main window", 25)[0]
                xdo("windowfocus", self.window, "mousemove", 1935, 1150)
                # A mapped X11 window may still be black while the renderer starts.
                wait_for(lambda: self.capture().getcolors(50) is None,
                         "main window did not paint its first frame")
                yield
                xdo("windowfocus", self.window)
                key("ctrl+q")
                require(proc.wait(timeout=12) == 0, "abnormal exit")
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                diagnostics.seek(0)
                log = diagnostics.read().decode(errors="replace")
                if log:
                    print(log, file=sys.stderr, end="", flush=True)
            require("ui linux: no Wayland" not in log, "display connection failed during window creation")

    def capture(self, name=None, window=None):
        raw = subprocess.check_output(["import", "-window", window or self.window, "png:-"], timeout=10)
        image = Image.open(io.BytesIO(raw)).convert("RGB")
        if name:
            require(image.getcolors(50) is None, f"blank or incomplete screen: {name}")
            image.save(self.output / f"{name}.png")
        return image

    def size(self, w, h):
        xdo("windowsize", self.window, w, h, "mousemove", 1935, 1150)
        time.sleep(0.62)
        require(self.capture().size == (w, h), "wrong desktop size")

    def create(self, vault):
        with self.gui(vault):
            self.capture("welcome")
            key("ctrl+n")
            paste("外语::::日语")
            key("Return")
            require(not query(vault, "SELECT uid FROM decks"), "partial invalid hierarchy")
            key("ctrl+a")
            paste(FIRST)
            key("Return")
            wait_for(lambda: len(query(vault, "SELECT uid FROM decks")) == 2, "child deck creation")
            key("ctrl+n")
            paste(QUESTION)
            self.capture("new-note")
            key("ctrl+s")
            sql = "SELECT n.front_md,d.full_path FROM notes n JOIN decks d ON n.deck_uid=d.uid"
            wait_for(lambda: query(vault, sql) == [(QUESTION, FIRST)], "wrong note content or destination")
            self.passed("empty vault, invalid path, nested deck, focused new note")
        self.passed("saved UTF-8 persisted", deck=FIRST)

    def typed(self, vault):
        with self.gui(vault):
            key("ctrl+2")
            time.sleep(0.45)
            xdo("type", "--delay", 70, "ab 3")
            time.sleep(0.35)
            self.capture("typed-before")
            require(events(vault) == (0, 0), "typing triggered a rating")
            key("ctrl+a", "ctrl+c")
            require(copied() == "ab 3", "typed text did not reach the answer field verbatim")
            key("Right", "Return")
            self.capture("typed-comparison")
            key("3")
            wait_for(lambda: events(vault) == (1, 0), "could not rate after revealing")
            time.sleep(0.4)
            xdo("type", "--delay", 55, "ab 3")
            time.sleep(0.25)
            require(events(vault) == (1, 0), "next question was not protected")
            self.capture("typed-next")
            key("ctrl+k", "Escape")
            xdo("type", "--delay", 60, "x")
            key("ctrl+a", "ctrl+c")
            require(copied() == "ab 3x", "palette lost focus or replaced the typed draft")
            require(events(vault) == (1, 0), "closing the palette rated a card")
            self.passed("typed answer, explicit reveal, one rating, next field", events=events(vault))
            key("ctrl+z")
            require(events(vault) == (1, 0), "text shortcut undid a review")
            self.command("撤销评分")
            wait_for(lambda: events(vault) == (1, 1), "explicit palette undo")
            self.capture("typed-undo")
            xdo("type", "--delay", 65, "new 3")
            key("ctrl+a", "ctrl+c")
            require(copied() == "new 3" and events(vault) == (1, 1), "undo did not restore question focus")
            self.passed("text editing isolated from explicit rating undo, input restored", events=events(vault))

    def command(self, value):
        key("ctrl+k")
        paste(value)
        key("Return")
        time.sleep(0.35)

    def statistics(self, vault):
        """Use actual grades and undo. Pointer probes are scoped to the Chinese 1080×720 layout."""
        def changed(a, b, box, reason):
            require(ImageChops.difference(a.crop(box), b.crop(box)).getbbox(), reason)

        with self.gui(vault):
            self.size(1080, 720)
            key("ctrl+6")
            empty = self.capture("statistics-empty")
            key("ctrl+2")
            time.sleep(0.36)
            key("space")
            key("3")
            wait_for(lambda: events(vault) == (1, 0), "statistics fixture rating")
            key("ctrl+6")
            overview = self.capture("statistics-overview")
            changed(empty, overview, (248, 176, 624, 256), "today counts did not change")
            click(1021, 450)
            pin = self.capture("statistics-value")
            changed(overview, pin, (251, 386, 1032, 418), "last history bar was not selectable")
            click(824, 315)
            week = self.capture("statistics-week")
            changed(pin, week, (260, 430, 1036, 590), "period did not change histogram")
            click(549, 360)
            timed = self.capture("statistics-time")
            changed(week, timed, (245, 345, 1036, 420), "time metric did not switch")
            previous = timed
            for x, tab in ((319, "calendar"), (375, "reviews"), (432, "cards")):
                click(x, 78)
                frame = self.capture("statistics-" + tab)
                changed(previous, frame, (251, 115, 1022, 475), f"tab did not open: {tab}")
                previous = frame
            click(950, 78)
            scope = self.capture("statistics-scope")
            changed(previous, scope, (251, 115, 1022, 475), "missing statistics scope picker")
            key("Escape")
            returned = self.capture()
            require(not ImageChops.difference(previous.crop((251, 115, 1022, 475)),
                                             returned.crop((251, 115, 1022, 475))).getbbox(),
                    "Escape did not restore statistics")
            require(events(vault) == (1, 0), "statistics added reviews")
            self.passed("statistics tabs, trend filters, pointer selection and scope dismissal")
            click(258, 78)
            key("ctrl+2")
            key("ctrl+z")
            wait_for(lambda: events(vault) == (1, 1), "missing undo before statistics refresh")
            key("ctrl+6")
            undone = self.capture("statistics-undo")
            region = (248, 176, 624, 256)
            require(not ImageChops.difference(empty.crop(region), undone.crop(region)).getbbox(),
                    "undo did not clear statistics")
            self.size(520, 440)
            self.capture("statistics-narrow")
            self.command("language")
            self.command("theme")
            self.capture("statistics-narrow-english-dark")
            require(events(vault) == (1, 1), "statistics navigation changed history")
            self.passed("statistics after undo, compact English dark mode")

    def study(self, vault):
        with self.gui(vault):
            self.command("language")
            require(settings(vault).get("chinese") is False, "English action")
            self.capture("english")
            self.command("简体中文")
            require(settings(vault).get("chinese") is True, "Chinese action")
            self.passed("bidirectional language change")
            for mode in ("light", "dark"):
                if mode == "dark":
                    self.command("theme")
                    require(settings(vault).get("dark") is True, "dark appearance")
                self.size(520, 440)
                key("ctrl+2")
                self.capture(mode+"-narrow-review")
                key("4")
                click(62, 21)
                require(windows() == [self.window], "window minimized or closed")
                landing = self.capture(mode+"-narrow-click")
                key("ctrl+1")
                home = self.capture()
                # Compare the static hero rather than relying on OCR or title text.
                area = (30, 64, 483, 181)
                require(not ImageChops.difference(landing.crop(area), home.crop(area)).getbbox(),
                        "Decks center and direct shortcut disagree")
                require(events(vault) == (0, 0), "unrevealed key rated")
                for w, h in SIZES:
                    self.size(w, h)
                    self.capture(f"{mode}-{w}x{h}")
                self.passed("narrow navigation and six actual sizes", mode=mode)
            self.size(1280, 720)
            key("ctrl+3")
            time.sleep(0.35)
            click(490, 340)
            time.sleep(0.76)
            inspected = self.capture("card-inspector")
            click(1251, 65)
            stepped = self.capture("next-card")
            def patch(image, x, y):
                return image.crop((x, y, x + 30, y + 20)).tobytes()
            require(patch(inspected, 606, 237) != patch(stepped, 606, 237)
                    and patch(inspected, 606, 237) == patch(stepped, 606, 297),
                    "card selection did not move by one row")
            roi = (983, 84, 1257, 232)
            require(ImageChops.difference(inspected.crop(roi), stepped.crop(roi)).getbbox(),
                    "card details did not follow selection")
            click(1222, 24)
            aux = wait_for(lambda: windows("^Recolo "), "detach failed")[0]
            xdo("windowmove", aux, 1360, 68, "windowfocus", aux)
            time.sleep(0.64)
            self.capture("detached-card", aux)
            click(1679, 92)
            wait_for(lambda: not windows("^Recolo "), "redock failed")
            xdo("windowfocus", self.window)
            time.sleep(0.75)
            restored = self.capture("docked-card")
            require(not ImageChops.difference(stepped.crop(roi), restored.crop(roi)).getbbox(),
                    "redocking changed the current card")
            require(events(vault) == (0, 0), "inspection changed event history")
            self.passed("step between cards, detach, dock back onto the same card")
            key("ctrl+1")
            key("ctrl+i")
            time.sleep(0.42)
            # Reset to a single pane, then open the study list from the narrow host.
            self.size(520, 440)
            key("ctrl+i")
            aux = wait_for(lambda: windows("^Recolo "), "missing separate window")[0]
            xdo("windowmove", aux, 650, 62)
            time.sleep(0.4)
            self.capture("detached", aux)
            xdo("windowfocus", self.window)
            key("ctrl+2", "ctrl+shift+f")
            wait_for(lambda: not windows("^Recolo "), "focus mode left study list open")
            self.capture("focus")
            key("Escape")
            aux = wait_for(lambda: windows("^Recolo "), "focus mode forgot study list")[0]
            self.passed("focus mode hides and restores separate study list")
            xdo("windowfocus", aux)
            key("ctrl+w")
            wait_for(lambda: not windows("^Recolo "), "separate window did not close")
            require(windows() == [self.window] and events(vault) == (0, 0), "tool window affected main")
            self.passed("separate study list closes independently")
            xdo("windowfocus", self.window)
            self.size(1080, 720)
            key("ctrl+2")
            time.sleep(0.35)
            question = self.capture()
            hold("space")
            revealed = self.capture("hold-space")
            require(ImageChops.difference(question, revealed).getbbox(), "Space had no effect")
            hold("3")
            wait_for(lambda: events(vault) == (1, 0), "hold did not leave the answer visible")
            for n in range(2, 5):
                key("space")
                key("3")
                wait_for(lambda: events(vault) == (n, 0), "single rating count")
            hold("ctrl+z")
            require(events(vault) == (4, 1), "undo repeated")
            key("ctrl+z", "ctrl+z")
            wait_for(lambda: events(vault) == (4, 3), "two genuine undo taps")
            self.passed("held Space and Ctrl+Z, two deliberate presses", events=events(vault))
        with self.gui(vault):
            require(settings(vault)["dark"] and settings(vault)["chinese"], "preferences not persisted")
            key("ctrl+2")
            key("ctrl+z")
            wait_for(lambda: events(vault) == (4, 4), "restart undo")
            self.passed("restart, preferences and undo", events=events(vault))


def run(executable, output):
    with tempfile.TemporaryDirectory(prefix="recolo-ui-") as tmp:
        at = Path(tmp)
        vault, typed = at / "study", at / "typed"
        trial = Trial(executable, output)
        trial.create(vault)
        shutil.copytree(vault, typed)
        seed(typed, True)
        seed(vault, False)
        stats = at / "statistics"
        shutil.copytree(vault, stats)
        trial.statistics(stats)
        trial.typed(typed)
        trial.study(vault)
        receipt = {"platform": "Linux Xvfb, synthetic input", "binary_sha256": hashlib.sha256(executable.read_bytes()).hexdigest(),
                   "tests": trial.results, "sizes": SIZES,
                   "excludes": ["macOS", "physical keyboard", "native IME", "speaker output", "pixel fidelity"]}
        (output / "run.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2)+"\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("binary", type=Path)
    ap.add_argument("output", type=Path, help="a new directory for synthetic screenshots and run.json")
    args = ap.parse_args()
    executable, output = args.binary.resolve(), args.output.resolve()
    require(sys.platform == "linux" and executable.is_file(), "Linux desktop binary required")
    for tool in ("Xvfb", "xvfb-run", "xauth", "xclip", "xdotool", "import"):
        require(shutil.which(tool), f"missing dependency {tool}")
    output.mkdir(parents=True, exist_ok=False)
    # Always own the display. Never use the user's desktop, clipboard or a supplied database.
    env = os.environ.copy()
    for name in ("WAYLAND_DISPLAY", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"):
        env.pop(name, None)
    env.update(LANG="C.UTF-8", GDK_BACKEND="x11", LP_NUM_THREADS="3", OPENBLAS_NUM_THREADS="1")
    worker = ("import runpy,sys,pathlib; runpy.run_path(sys.argv[1])['run']"
              "(pathlib.Path(sys.argv[2]),pathlib.Path(sys.argv[3]))")
    # xdotool and the app disconnect between trials. Do not let Xvfb reset
    # its display while the next client is opening a connection.
    subprocess.run(["xvfb-run", "-a", "-s", "-screen 0 1960x1180x24 -nolisten tcp -noreset",
                    sys.executable, "-c", worker, Path(__file__).resolve(), executable, output],
                   env=env, check=True, timeout=300)


if __name__ == "__main__":
    main()
