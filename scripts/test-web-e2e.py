#!/usr/bin/env python3
"""
Recolo Unified Web Platform — End-to-End Playwright Verification & Visual QA Suite.

Spawns a real `node apps/web/server.mjs --demo` gateway backed by the compiled
native Blood core (`build/recolo-web-core`), exercises every screen, real
SQLite persistence across page reloads, offline KaTeX, WAV media range delivery,
APKG/Backup downloads, keyboard shortcuts, tooltips, and responsive viewports
across Chromium and WebKit, and captures high-resolution QA screenshots.
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import os
import shutil
import signal
import socket
import sqlite3
import statistics
import subprocess
import sys
import tarfile
import tempfile
import time
import traceback
import urllib.error
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

from playwright.sync_api import Browser, Page, Response, sync_playwright


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SERVER = REPO_ROOT / "apps" / "web" / "server.mjs"
CORE_CANDIDATES = [
    REPO_ROOT / "build" / name for name in (
        "recolo-web-core", "recolo-linux", "recolo-linux-desktop", "recolo-linux-desktop-dev", "recolo-desktop",
    )
]
DEFAULT_CORE_BIN = (Path(os.environ["RECOLO_BIN"]).expanduser() if os.environ.get("RECOLO_BIN")
                    else next((p for p in CORE_CANDIDATES if p.is_file() and os.access(p, os.X_OK)), CORE_CANDIDATES[0]))
DEFAULT_SCREENSHOTS = Path("/tmp/recolo-web-qa")
PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)
CSS_BG_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc`h\xf8"
    b"\xff\x1f\x00\x04\x82\x02\x7f\xe7\xd8Zl\x00\x00\x00\x00IEND\xaeB`\x82"
)


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def http_request(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    timeout: float = 20.0,
) -> tuple[int, dict[str, str], bytes, float]:
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
            dt_ms = (time.perf_counter() - t0) * 1000.0
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, hdrs, data, dt_ms
    except urllib.error.HTTPError as e:
        data = e.read()
        dt_ms = (time.perf_counter() - t0) * 1000.0
        hdrs = {k.lower(): v for k, v in e.headers.items()}
        return e.code, hdrs, data, dt_ms


def rpc_http(base_url: str, method: str, params: dict[str, Any] | None = None) -> tuple[dict[str, Any], float | None, float]:
    payload = json.dumps({"method": method, "params": params or {}}).encode("utf-8")
    status, hdrs, raw, wall_ms = http_request(
        f"{base_url}/api/rpc",
        method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        body=payload,
    )
    if status != 200:
        raise AssertionError(f"RPC {method} returned HTTP {status}: {raw.decode('utf-8', 'replace')}")
    obj = json.loads(raw.decode("utf-8"))
    if not obj.get("ok"):
        raise AssertionError(f"RPC {method} failed: {obj}")
    core_hdr = hdrs.get("x-recolo-core-ms")
    core_ms = float(core_hdr) if core_hdr is not None else None
    return obj["result"], core_ms, wall_ms


class GatewayServer:
    def __init__(self, port: int, vault_dir: Path, core_bin: Path, cloud: bool = False) -> None:
        self.port = port
        self.vault_dir = vault_dir
        self.core_bin = core_bin
        self.cloud = cloud
        self.base_url = f"http://127.0.0.1:{port}"
        self.proc: subprocess.Popen[str] | None = None
        self._log_file = None
        self.log_path = vault_dir.parent / f"gateway-{port}.log"

    def start(self) -> dict[str, Any]:
        self._log_file = open(self.log_path, "w", encoding="utf-8")
        cmd = [
            "node",
            str(DEFAULT_SERVER),
            "--demo",
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "--vault",
            str(self.vault_dir),
            "--bin",
            str(self.core_bin),
        ]
        if self.cloud:
            cmd = ["node", "apps/cloud/local.mjs"]
        self.proc = subprocess.Popen(
            cmd,
            env={**os.environ, "PORT": str(self.port)} if self.cloud else None,
            cwd=str(REPO_ROOT),
            stdout=self._log_file,
            stderr=subprocess.STDOUT,
            text=True,
        )
        deadline = time.monotonic() + 30.0
        last_err = ""
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                self._log_file.flush()
                logs = self.log_path.read_text("utf-8", errors="replace")
                raise RuntimeError(
                    f"Gateway exited prematurely (code {self.proc.returncode}):\n{logs}"
                )
            try:
                status, _, raw, _ = http_request(f"{self.base_url}/api/health", timeout=2.0)
                if status == 200:
                    data = json.loads(raw.decode("utf-8"))
                    if data.get("ok"):
                        return data
            except Exception as exc:
                last_err = str(exc)
            time.sleep(0.15)
        self.stop()
        raise TimeoutError(f"Gateway did not become healthy within 30s (last error: {last_err})")

    def read_logs(self) -> str:
        if self._log_file:
            try:
                self._log_file.flush()
            except Exception:
                pass
        if self.log_path.exists():
            return self.log_path.read_text("utf-8", errors="replace")
        return ""

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(signal.SIGTERM)
            try:
                self.proc.wait(timeout=8.0)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5.0)
        if self._log_file:
            try:
                self._log_file.close()
            except Exception:
                pass
            self._log_file = None


class SessionTracker:
    def __init__(self, base_url: str) -> None:
        self.base_url = base_url
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        self.bad_responses: list[str] = []
        self.media_hits: list[tuple[str, int]] = []
        self.rpc_core_ms: dict[str, list[float]] = defaultdict(list)

    def attach(self, page: Page) -> None:
        def on_console(msg: Any) -> None:
            if msg.type == "error":
                self.console_errors.append(f"[{msg.location}] {msg.text}")

        def on_pageerror(err: Any) -> None:
            self.page_errors.append(str(err))

        def on_response(resp: Response) -> None:
            url = resp.url
            status = resp.status
            if "/media/" in url:
                self.media_hits.append((url, status))
            if status >= 400:
                self.bad_responses.append(f"HTTP {status} {resp.request.method} {url}")
            if url.endswith("/api/rpc") and resp.request.method == "POST":
                core_ms_hdr = resp.headers.get("x-recolo-core-ms")
                if core_ms_hdr is not None:
                    try:
                        val = float(core_ms_hdr)
                        post_data = resp.request.post_data or "{}"
                        method_name = json.loads(post_data).get("method", "unknown")
                        self.rpc_core_ms[method_name].append(val)
                    except Exception:
                        pass

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("response", on_response)

    def assert_clean(self, context_label: str) -> None:
        errs = []
        if self.console_errors:
            errs.append(f"console errors ({len(self.console_errors)}): {self.console_errors[:5]}")
        if self.page_errors:
            errs.append(f"page errors ({len(self.page_errors)}): {self.page_errors[:5]}")
        if self.bad_responses:
            errs.append(f"HTTP 4xx/5xx responses ({len(self.bad_responses)}): {self.bad_responses[:5]}")
        if errs:
            raise AssertionError(f"[{context_label}] Runtime errors detected:\n  - " + "\n  - ".join(errs))


def wait_for_fonts_and_paint(page: Page, delay_ms: int = 200) -> None:
    page.evaluate("() => document.fonts ? document.fonts.ready : Promise.resolve()")
    page.wait_for_timeout(delay_ms)


def assert_zero_overflow(page: Page, route_label: str, vp_label: str) -> dict[str, int]:
    dims = page.evaluate(
        "() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, bodyScrollWidth: document.body.scrollWidth })"
    )
    if dims["scrollWidth"] > dims["innerWidth"] + 1:
        raise AssertionError(
            f"Horizontal overflow on {route_label} @ {vp_label}: "
            f"scrollWidth={dims['scrollWidth']} > innerWidth={dims['innerWidth']} "
            f"(bodyScrollWidth={dims['bodyScrollWidth']})"
        )
    return dims


def verify_http_endpoints(base_url: str, report: dict[str, Any]) -> None:
    ep_metrics: dict[str, Any] = {}

    # 1. /api/health
    status, _, raw, ms = http_request(f"{base_url}/api/health")
    assert status == 200, f"/api/health returned {status}"
    health = json.loads(raw.decode("utf-8"))
    assert health.get("ok") is True and health.get("core", {}).get("status") == "running", f"Bad health: {health}"
    ep_metrics["GET /api/health"] = {"status": status, "ms": round(ms, 2)}

    # 2. /api/download/apkg -> valid ZIP (PK\x03\x04)
    status, hdrs, raw, ms = http_request(f"{base_url}/api/download/apkg")
    assert status == 200, f"/api/download/apkg returned HTTP {status}"
    assert raw[:4] == b"PK\x03\x04", f"/api/download/apkg missing ZIP magic: {raw[:16]!r}"
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        names = zf.namelist()
        assert len(names) >= 1, "Exported .apkg ZIP is empty"
    ep_metrics["GET /api/download/apkg"] = {
        "status": status,
        "bytes": len(raw),
        "entries": len(names),
        "ms": round(ms, 2),
    }

    # 3. /api/download/backup -> valid gzipped tar
    status, _, raw, ms = http_request(f"{base_url}/api/download/backup")
    assert status == 200, f"/api/download/backup returned HTTP {status}"
    assert raw[:2] == b"\x1f\x8b", f"/api/download/backup missing gzip magic: {raw[:8]!r}"
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        members = tf.getnames()
        assert len(members) >= 1, "Exported backup archive is empty"
    ep_metrics["GET /api/download/backup"] = {
        "status": status,
        "bytes": len(raw),
        "members": len(members),
        "ms": round(ms, 2),
    }

    # 4. /media/chime.wav full (200) + Range (206) + path traversal rejection (403)
    status, _, raw, ms = http_request(f"{base_url}/media/chime.wav")
    assert status == 200, f"/media/chime.wav returned HTTP {status}"
    assert raw[:4] == b"RIFF" and raw[8:12] == b"WAVE", f"Invalid WAV header: {raw[:12]!r}"
    ep_metrics["GET /media/chime.wav"] = {"status": status, "bytes": len(raw), "ms": round(ms, 2)}

    status_r, hdrs_r, raw_r, ms_r = http_request(
        f"{base_url}/media/chime.wav", headers={"Range": "bytes=0-63"}
    )
    assert status_r == 206, f"/media/chime.wav Range returned HTTP {status_r}"
    assert len(raw_r) == 64, f"Expected 64 range bytes, got {len(raw_r)}"
    assert "bytes 0-63/" in hdrs_r.get("content-range", ""), f"Unexpected Content-Range: {hdrs_r}"
    ep_metrics["GET /media/chime.wav (Range)"] = {"status": status_r, "bytes": len(raw_r), "ms": round(ms_r, 2)}

    status_trav, _, _, _ = http_request(f"{base_url}/media/..%2fvault.db")
    assert status_trav == 403, f"Path traversal should be 403, got {status_trav}"
    ep_metrics["GET /media/..%2fvault.db (security)"] = {"status": status_trav}

    # 5. Offline KaTeX assets
    status_kjs, _, kjs, ms_kjs = http_request(f"{base_url}/katex/katex.min.js")
    status_kcss, _, kcss, _ = http_request(f"{base_url}/katex/katex.min.css")
    assert status_kjs == 200 and len(kjs) > 50_000, f"Bad katex.min.js ({status_kjs}, {len(kjs)} bytes)"
    assert status_kcss == 200 and len(kcss) > 5_000, f"Bad katex.min.css ({status_kcss}, {len(kcss)} bytes)"
    ep_metrics["GET /katex/katex.min.js"] = {"status": status_kjs, "bytes": len(kjs), "ms": round(ms_kjs, 2)}

    # 6. Gateway CSP + DNS-rebinding Host + Cross-Port Origin + Forbidden Host-Path RPC hardening
    status_root, hdrs_root, _, _ = http_request(f"{base_url}/")
    assert status_root == 200, f"GET / returned {status_root}"
    assert "script-src 'self'" in hdrs_root.get("content-security-policy", ""), (
        f"Missing strict script-src 'self' CSP on /: {hdrs_root.get('content-security-policy')}"
    )
    status_m_csp, hdrs_m_csp, _, _ = http_request(f"{base_url}/media/chime.wav")
    assert status_m_csp == 200 and "default-src 'none'" in hdrs_m_csp.get("content-security-policy", ""), (
        f"Missing sandboxed MEDIA_CSP on /media/chime.wav: {hdrs_m_csp.get('content-security-policy')}"
    )

    status_host, _, _, _ = http_request(f"{base_url}/api/health", headers={"Host": "evil.example"})
    assert status_host == 403, f"DNS-rebinding Host header should be 403, got {status_host}"
    ep_metrics["GET /api/health (Host=evil.example)"] = {"status": status_host}

    port_str = base_url.rsplit(":", 1)[-1]
    status_host_at, _, _, _ = http_request(f"{base_url}/api/health", headers={"Host": f"evil@127.0.0.1:{port_str}"})
    assert status_host_at == 403, f"Userinfo-spoofed Host header should be 403, got {status_host_at}"
    ep_metrics["GET /api/health (Host=evil@127.0.0.1)"] = {"status": status_host_at}

    status_orig, _, _, _ = http_request(
        f"{base_url}/api/rpc",
        method="POST",
        headers={"Content-Type": "application/json", "Origin": "http://localhost:9999"},
        body=b'{"method":"vault.state","params":{}}',
    )
    assert status_orig == 403, f"Cross-port Origin should be 403, got {status_orig}"
    ep_metrics["POST /api/rpc (cross-port Origin)"] = {"status": status_orig}

    status_sfs, _, _, _ = http_request(
        f"{base_url}/api/rpc",
        method="POST",
        headers={"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site"},
        body=b'{"method":"vault.state","params":{}}',
    )
    assert status_sfs == 403, f"Sec-Fetch-Site: cross-site on /api/rpc should be 403, got {status_sfs}"
    ep_metrics["POST /api/rpc (Sec-Fetch-Site=cross-site)"] = {"status": status_sfs}

    status_forb, _, _, _ = http_request(
        f"{base_url}/api/rpc",
        method="POST",
        headers={"Content-Type": "application/json"},
        body=b'{"method":"anki.export","params":{"output_path":"/tmp/forbid.apkg"}}',
    )
    assert status_forb == 403, f"Host-path RPC method anki.export over HTTP should be 403, got {status_forb}"
    ep_metrics["POST /api/rpc (forbidden host-path method)"] = {"status": status_forb}

    # 7. POST /api/upload/media (SHA-256 deduplicating media upload + sandboxed delivery)
    status_up, _, raw_up, ms_up = http_request(
        f"{base_url}/api/upload/media",
        method="POST",
        headers={"Content-Type": "image/png", "X-Filename": "e2e-pixel.png"},
        body=PNG_1X1,
    )
    assert status_up == 200, f"POST /api/upload/media returned {status_up}: {raw_up!r}"
    up_obj = json.loads(raw_up.decode("utf-8"))
    assert up_obj.get("ok") is True and up_obj["result"]["filename"].endswith(".png"), f"Bad upload payload: {up_obj}"
    up_name = up_obj["result"]["filename"]
    status_up_get, hdrs_up_get, raw_up_get, _ = http_request(f"{base_url}/media/{up_name}")
    assert status_up_get == 200 and raw_up_get == PNG_1X1, "Uploaded PNG roundtrip mismatch"
    assert "default-src 'none'" in hdrs_up_get.get("content-security-policy", ""), "Missing MEDIA_CSP on uploaded PNG"
    ep_metrics["POST /api/upload/media"] = {"status": status_up, "filename": up_name, "ms": round(ms_up, 2)}

    report["http_endpoints"] = ep_metrics


def hold_rpc(page: Page, method: str, *, before_send: bool) -> None:
    """Delay one real request or response until the test explicitly releases it."""
    page.evaluate(
        """([method, beforeSend]) => {
            const fetch = window.fetch.bind(window);
            window.releaseRpc = null;
            window.fetch = async (url, init) => {
                if (url !== '/api/rpc' || JSON.parse(init.body).method !== method) return fetch(url, init);
                window.fetch = fetch;
                const response = beforeSend ? null : await fetch(url, init);
                await new Promise(resolve => window.releaseRpc = resolve);
                return response || fetch(url, init);
            };
        }""",
        [method, before_send],
    )


def verify_concurrent_edits(browser: Browser, base_url: str) -> dict[str, str]:
    """Exercise two real pages, including expected conflicts outside the clean-session audit."""
    deck, _, _ = rpc_http(base_url, "deck.create", {"name": "同步验证"})
    context = browser.new_context(viewport={"width": 1280, "height": 850})
    context.set_default_timeout(12_000)
    failures: list[str] = []
    conflicts: list[str] = []

    def check_response(response: Response) -> None:
        if response.status >= 400:
            if response.url.endswith("/api/rpc") and response.status in (400, 409):
                conflicts.append(response.json()["error"]["code"])
            else:
                failures.append(f"{response.status} {response.url}")

    context.on("response", check_response)
    context.on("weberror", lambda err: failures.append(str(err.error)))
    try:
        first = context.new_page()
        first.goto(base_url + "/editor", wait_until="domcontentloaded")
        first.locator("#editor-deck").select_option(deck["deck_uid"])
        first.locator("#editor-notetype").select_option("01900000-0000-7000-8000-000000000001")
        title = "同步验证-" + "甲" * 95
        front = first.locator("#editor-field-0")
        front.fill(title + "旧")
        first.locator("#editor-field-1").fill("答案")
        for ending in ["旧", "新"]:
            front.fill(title + ending)
            first.wait_for_function(
                "s => document.querySelector('#editor-preview-surface')?.textContent.includes(s)",
                arg=title + ending,
            )
        first.locator('[data-editor-tab="template"]').click()
        qfmt = "{{#Front}}有内容 {{Deck}} {{Front}}{{/Front}}{{^Front}}无内容{{/Front}}"
        first.locator("#editor-qfmt").fill(qfmt)
        first.wait_for_function("""() => {
            const text = document.querySelector('#editor-preview-surface')?.textContent || '';
            return text.includes('有内容 同步验证') && !text.includes('无内容') && !text.includes('{{');
        }""")
        surface = first.locator("#editor-preview-surface")
        first.locator("#editor-qfmt").fill(qfmt + " {{hint:Back}}")
        hint = surface.locator("details.recolo-hint")
        hint.locator("summary").wait_for(state="visible")
        assert not hint.locator(".recolo-hint-body").is_visible()
        hint.locator("summary").click()
        assert hint.locator(".recolo-hint-body").inner_text().strip() == "答案"
        first.locator("#editor-qfmt").fill(qfmt)
        hint.wait_for(state="detached")
        # Change only the audio. A preview keyed solely by the resulting HTML
        # would retain the previous controls or fail to show a player at all.
        afmt = first.locator("#editor-afmt").input_value()
        first.locator("#editor-qfmt").fill("[sound:chime.wav]" + qfmt)
        surface.locator(".rc-audio-play").wait_for(state="visible")
        assert surface.locator(".rc-audio-name").all_text_contents() == ["chime.wav"]
        assert "[sound:" not in surface.inner_text()
        first.locator('[data-preview-side="both"]').click()
        surface.locator("[data-preview-both-front] .rc-audio-play").wait_for(state="visible")
        assert surface.locator("[data-preview-both-back] .rc-audio-play").count() == 0
        first.locator("#editor-afmt").fill(afmt + "[sound:chime.wav]")
        surface.locator("[data-preview-both-back] .rc-audio-play").wait_for(state="visible")
        assert surface.locator(".rc-audio-name").all_text_contents() == ["chime.wav", "chime.wav"]
        first.locator('[data-preview-side="back"]').click()
        surface.locator(':scope > [data-side="back"] .rc-audio-play').wait_for(state="visible")
        first.locator("#editor-afmt").fill(afmt)
        first.locator("#editor-qfmt").fill(qfmt)
        surface.locator(".rc-audio-play").wait_for(state="detached")
        first.locator('[data-preview-side="front"]').click()
        surface.locator(':scope > [data-side="front"]').wait_for(state="visible")
        surface.locator(".rc-audio-play").wait_for(state="detached")
        first.locator("#editor-notetype").select_option("01900000-0000-7000-8000-000000000003")
        first.locator('#modal-root [data-action="cancel"]').click()
        assert first.locator("#editor-qfmt").input_value() == qfmt
        first.locator("#editor-save-template").click()
        first.wait_for_function("() => !window.__RECOLO__.store.get().editor.saving")
        first.locator('[data-editor-tab="fields"]').click()
        assert front.input_value() == title + "新"

        # Keystrokes after the SQLite commit, before the HTTP response, must survive.
        hold_rpc(first, "editor.save_note", before_send=False)
        first.locator("#editor-tag-input").fill("pending-tag")
        first.keyboard.press("Control+s")
        first.wait_for_function("() => !!window.releaseRpc")
        front.fill("保存期间继续输入")
        first.evaluate("() => window.releaseRpc()")
        first.wait_for_function("""() => {
            const e = window.__RECOLO__.store.get().editor;
            return e.noteUid && !e.saving && e.dirty;
        }""")
        uid = first.evaluate("() => window.__RECOLO__.store.get().editor.noteUid")
        assert front.input_value() == "保存期间继续输入"
        first.locator('[data-action="editor-new-note"]').click()
        first.locator('#modal-root [data-action="cancel"]').click()
        assert front.input_value() == "保存期间继续输入"
        first.locator("#editor-save").click()
        first.wait_for_function("() => !window.__RECOLO__.store.get().editor.dirty")
        note, _, _ = rpc_http(base_url, "editor.load_note", {"note_uid": uid})
        assert note["field_values"][0] == "保存期间继续输入" and "pending-tag" in note["tags"]
        rows, _, _ = rpc_http(base_url, "browser.query", {"deck_prefix": deck["full_path"]})
        assert rows["total"] == 1

        other = context.new_page()
        other.goto(base_url, wait_until="domcontentloaded")
        other.wait_for_function("() => window.__RECOLO__?.store.get().ready")
        other.evaluate("id => window.__RECOLO__.actions.openCardEditor(id)", uid)
        other.locator("#editor-field-0").fill("另一个页面的草稿")
        first.bring_to_front()
        front.fill("已提交的版本")
        first.locator("#editor-save").click()
        first.wait_for_function("() => !window.__RECOLO__.store.get().editor.dirty")
        other.bring_to_front()
        other.locator("#editor-save").click()
        other.locator("#toast-root .toast-error").wait_for(state="visible")
        assert other.locator("#editor-field-0").input_value() == "另一个页面的草稿"
        assert other.evaluate("() => window.__RECOLO__.store.get().editor.dirty")
        note, _, _ = rpc_http(base_url, "editor.load_note", {"note_uid": uid})
        assert note["field_values"][0] == "已提交的版本"
        assert conflicts == ["STALE_NOTE"], conflicts

        # A second page has already seen the answer and submitted a grade when
        # the first page wins. Only one review event may be recorded.
        for tab in [first, other]:
            tab.bring_to_front()
            tab.evaluate("path => window.__RECOLO__.actions.startStudy(path)", deck["full_path"])
            tab.locator("#btn-show-answer").click()
            tab.locator("#btn-rate-3").wait_for(state="visible")
        events_before = first.evaluate("() => window.__RECOLO__.store.get().vault.totals.events")
        hold_rpc(other, "review.commit", before_send=True)
        other.locator("#btn-rate-3").click()
        other.wait_for_function("() => !!window.releaseRpc")
        first.bring_to_front()
        first.locator("#btn-rate-3").click()
        first.wait_for_function("n => window.__RECOLO__.store.get().vault.totals.events === n + 1", arg=events_before)
        other.bring_to_front()
        other.wait_for_function("n => window.__RECOLO__.store.get().vault.totals.events === n + 1", arg=events_before)
        with other.expect_response(lambda r: r.url.endswith("/api/rpc") and r.status >= 400):
            other.evaluate("() => window.releaseRpc()")
        other.wait_for_function("() => !window.__RECOLO__.store.get().review.animatingOut")
        after, _, _ = rpc_http(base_url, "vault.state")
        assert after["totals"]["events"] == events_before + 1
        assert conflicts == ["STALE_NOTE", "STALE_REVIEW"], conflicts
        assert not failures, failures
        return {"editor_save_race": "PASS", "template_preview": "PASS", "template_audio": "PASS",
                "multi_tab_conflicts": "PASS"}
    finally:
        context.close()


def verify_card_management(browser: Browser, base_url: str) -> dict[str, str]:
    parent = "卡组管理"
    rpc_http(base_url, "deck.create", {"name": parent})
    child, _, _ = rpc_http(base_url, "deck.create", {"name": "子组", "parent_path": parent})
    rpc_http(base_url, "editor.save_note", {
        "deck_uid": child["deck_uid"],
        "field_values": ["{{c1::first}} and {{c2::second}}", "two clozes"],
    })
    listing, _, _ = rpc_http(base_url, "browser.query", {"deck_prefix": parent})
    second = next(row for row in listing["rows"] if row["ordinal"] == 2)
    uid = second["card_uid"]
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    page.set_default_timeout(10_000)
    tracker = SessionTracker(base_url)
    tracker.attach(page)
    try:
        page.goto(base_url, wait_until="domcontentloaded")
        page.locator(f'button[data-inspect-deck="{child["full_path"]}"]').click()
        toggle = page.locator(f'[data-popover-toggle="{child["deck_uid"]}"]')
        toggle.click()
        page.locator('.popover-menu [data-deck-act="rename"]').click()
        assert page.locator("#modal-prompt-input").input_value() == "子组"
        page.locator("#modal-prompt-input").fill("复习")
        page.locator('.modal-dialog [data-action="confirm"]').click()
        page.wait_for_function("() => window.__RECOLO__.store.get().selectedDeckPath === '卡组管理::复习'")

        toggle.click()
        page.locator('.popover-menu [data-deck-act="limits"]').click()
        page.locator("#modal-new-limit").fill("0")
        page.locator("#modal-review-limit").fill("1000000")
        page.locator('.modal-dialog [data-action="confirm"]').click()
        assert page.locator("#modal-review-limit").is_visible()
        page.locator("#modal-review-limit").fill("123456")
        page.locator('.modal-dialog [data-action="confirm"]').click()
        page.wait_for_function("""uid => {
            const d = window.__RECOLO__.store.get().vault.decks.find(d => d.uid === uid);
            return d.new_limit === 0 && d.review_limit === 123456;
        }""", arg=child["deck_uid"])
        page.locator("#nav-browser").click()
        page.locator("#browser-deck-filter").select_option("卡组管理::复习")
        page.wait_for_function("() => !window.__RECOLO__.store.get().browser.loading && window.__RECOLO__.store.get().browser.total === 2")
        check = page.locator(f'[data-row-check="{uid}"]')
        check.check()
        page.locator('[data-bulk-action="bury"]').click()
        page.wait_for_function("id => window.__RECOLO__.store.get().browser.rows.find(row => row.card_uid === id)?.buried", arg=uid)
        page.locator(f'tr[data-card-uid="{uid}"] .col-card').click()
        page.locator(f'[data-insp-bury="{uid}"][data-buried="1"]').click()
        page.wait_for_function("""id => {
            const b = window.__RECOLO__.store.get().browser;
            return b.cardDetail?.card_uid === id && !b.cardDetail.buried && !b.detailLoading;
        }""", arg=uid)
        page.locator(f'[data-insp-edit-note][data-insp-card-uid="{uid}"]').click()
        page.locator('[data-cloze-ord="2"].is-active').wait_for(state="visible")
        page.wait_for_function("""() => {
            const front = document.querySelector('#editor-preview-surface')?.textContent || '';
            return front.includes('first') && !front.includes('second');
        }""")
        tracker.assert_clean("deck and card management")
        return {"nested_decks_and_limits": "PASS", "unbury_and_edit_cloze": "PASS"}
    finally:
        context.close()


def verify_cloud_start(browser: Browser, base_url: str) -> None:
    """Exercise a new owner's first visit before running the common suite."""
    context = browser.new_context(viewport={"width": 390, "height": 844}, timezone_id="UTC")
    page = context.new_page()
    page.set_default_timeout(12_000)
    tracker = SessionTracker(base_url)
    tracker.attach(page)
    try:
        page.goto(base_url, wait_until="domcontentloaded")
        page.locator('[data-decks-empty="1"]').wait_for(state="visible")
        assert page.evaluate("window.__RECOLO__.store.get().vault.totals.cards") == 0
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        page.locator("#btn-seed-demo").click()
        page.wait_for_function("() => window.__RECOLO__.store.get().vault.totals.cards === 19")
        page.goto(base_url + "/settings", wait_until="domcontentloaded")
        page.locator("#btn-settings-backup-restore").wait_for(state="attached")
        assert page.locator("#input-gguf-file, #btn-settings-seed-demo").count() == 0
        assert page.evaluate("window.__RECOLO__.store.get().vault.totals.events") == 55
        with page.expect_download() as download:
            page.locator("#btn-settings-backup-export").click()
        with tarfile.open(download.value.path(), mode="r:gz") as archive:
            assert {"backup.json", "records/snapshot.json", "media/chime.wav"}.issubset(archive.getnames())
        tracker.assert_clean("first cloud visit")
    finally:
        context.close()


def verify_sound_filenames(browser: Browser, base_url: str) -> dict[str, str]:
    """Import two distinct Anki filenames that would collide if decoded as URLs."""
    names = ["clip%20one.wav", "clip one.wav"]
    deck = "Percent sounds"
    model = {"name": "Percent audio", "type": 0, "flds": [{"name": "Front"}, {"name": "Back"}],
             "tmpls": [{"name": "Listen", "qfmt": "{{Front}}", "afmt": "{{Back}}"}]}
    status, _, wav, _ = http_request(f"{base_url}/media/chime.wav")
    assert status == 200
    package = io.BytesIO()
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "collection.anki2"
        db = sqlite3.connect(path)
        try:
            db.executescript("""
                CREATE TABLE col (models, decks, dconf);
                CREATE TABLE notes (id, guid, mid, mod, tags, flds);
                CREATE TABLE cards (id, nid, did, ord, mod, type, queue, due, ivl, reps, lapses);
                INSERT INTO cards VALUES (2,1,3,0,0,0,0,1,0,0,0);
            """)
            db.execute("INSERT INTO col VALUES (?,?,'{}')", (json.dumps({4: model}), json.dumps({3: {"name": deck}})))
            sounds = "".join(f"[sound:{name}]" for name in names)
            db.execute("INSERT INTO notes VALUES (1,'percent-sounds',4,0,'',?)", (sounds + "\x1fAnswer",))
            db.commit()
        finally:
            db.close()
        with zipfile.ZipFile(package, "w") as archive:
            archive.write(path, path.name)
            archive.writestr("media", json.dumps(dict(enumerate(names))))
            for i in range(len(names)):
                archive.writestr(str(i), wav)
    status, _, raw, _ = http_request(f"{base_url}/api/upload/apkg", method="POST", body=package.getvalue(),
                                     headers={"Content-Type": "application/octet-stream", "X-Filename": "sounds.apkg"})
    assert status == 200 and json.loads(raw)["result"]["media_files_imported"] == 2, raw[:240]
    context = browser.new_context()
    page = context.new_page()
    page.set_default_timeout(12_000)
    tracker = SessionTracker(base_url)
    tracker.attach(page)
    try:
        page.goto(base_url, wait_until="domcontentloaded")
        page.wait_for_function("() => window.__RECOLO__?.store.get().vault?.totals")
        page.evaluate("path => window.__RECOLO__.actions.startStudy(path)", deck)
        surface = page.locator("#review-card-surface")
        surface.locator(".rc-audio-play").first.wait_for(state="visible")
        assert surface.locator(".rc-audio-name").all_text_contents() == names
        for i in range(len(names)):
            surface.locator(".rc-audio-play").nth(i).click()
        page.wait_for_function("""() => ['/media/clip%2520one.wav', '/media/clip%20one.wav'].every(
            path => performance.getEntriesByName(location.origin + path).length > 0)""")
        paths = {url.removeprefix(base_url) for url, code in tracker.media_hits if code in (200, 206)}
        assert {"/media/clip%2520one.wav", "/media/clip%20one.wav"} <= paths, paths
        tracker.assert_clean("Anki sound filenames")
        return {"sound_filenames": "PASS"}
    finally:
        context.close()


def verify_cloud_review_updates(browser: Browser, base_url: str) -> dict[str, str]:
    """Grade outside the browser's BroadcastChannel, then write a local preference."""
    status, _, raw, _ = http_request(
        f"{base_url}/api/upload/media", method="POST", body=PNG_1X1,
        headers={"Content-Type": "image/png", "X-Filename": "diagram.png"},
    )
    assert status == 200 and json.loads(raw)["result"]["filename"] == "diagram.png"
    bg_name = "css-bg.png"
    bg_status, _, bg_raw, _ = http_request(
        f"{base_url}/api/upload/media", method="POST", body=CSS_BG_PNG,
        headers={"Content-Type": "image/png", "X-Filename": bg_name},
    )
    assert bg_status == 200 and json.loads(bg_raw)["result"]["filename"] == bg_name
    deck, _, _ = rpc_http(base_url, "deck.create", {"name": "跨设备复习"})
    note_type = "01900000-0000-7000-8000-000000000001"
    rpc_http(base_url, "editor.save_template", {
        "note_type_uid": note_type, "qfmt": '<img src="diagram.png" alt="Diagram"> {{Front}} {{hint:Back}}',
        "afmt": "{{FrontSide}}<hr>{{Back}}",
        "css": f".card {{ background-image: url('/media/{bg_name}'); }}",
    })
    for question in ["First", "Second"]:
        rpc_http(base_url, "editor.save_note", {
            "deck_uid": deck["deck_uid"], "note_type_uid": note_type,
            # Stray closing tags in pasted HTML must not escape the disclosure.
            "field_values": [question + ' <img data-src="skip.png" SRC = "diag&#114;am.png">',
                             "</div></div>Answer [sound:chime.wav]"],
        })
    # Background image is referenced only via note type CSS url('/media/...').
    bg_media_path = f"media/{bg_name}"
    media_before, _, _ = rpc_http(base_url, "media.check", {"delete_unused": False})
    assert bg_media_path not in media_before["missing_files"], media_before
    assert bg_media_path not in media_before["unused_files"], media_before
    rpc_http(base_url, "media.check", {"delete_unused": True})
    bg_get_status, _, bg_get_body, _ = http_request(f"{base_url}/media/{bg_name}")
    assert bg_get_status == 200 and bg_get_body == CSS_BG_PNG, (bg_get_status, len(bg_get_body))
    context = browser.new_context(viewport={"width": 1280, "height": 850}, timezone_id="UTC")
    page = context.new_page()
    page.set_default_timeout(12_000)
    tracker = SessionTracker(base_url)
    tracker.attach(page)
    try:
        page.goto(base_url, wait_until="domcontentloaded")
        page.wait_for_function("() => window.__RECOLO__?.store.get().vault?.totals")
        page.evaluate("""() => {
            window.playedClips = [];
            const play = HTMLMediaElement.prototype.play;
            HTMLMediaElement.prototype.play = function() {
                window.playedClips.push(this);
                return play.call(this);
            };
        }""")
        page.evaluate("path => window.__RECOLO__.actions.startStudy(path)", deck["full_path"])
        image = page.locator('#review-card-surface img[alt="Diagram"]')
        image.wait_for(state="visible")
        assert image.evaluate("async img => { await img.decode(); return img.naturalWidth; }") == 1
        assert image.get_attribute("src") == "/media/diagram.png"
        surface = page.locator("#review-card-surface")
        field_image = surface.locator('img:not([alt="Diagram"])')
        field_image.wait_for(state="visible")
        assert field_image.get_attribute("src") == "/media/diagram.png"
        assert field_image.evaluate("async img => { await img.decode(); return img.naturalWidth; }") == 1
        bg_path = f"/media/{bg_name}"
        page.wait_for_function(
            """path => {
                const scope = document.querySelector('#review-card-surface .recolo-note-scope');
                if (!scope || !getComputedStyle(scope).backgroundImage.includes(path)) return false;
                return performance.getEntriesByName(location.origin + path).length > 0;
            }""",
            arg=bg_path,
        )
        bg_hits = [code for url, code in tracker.media_hits if url == f"{base_url}{bg_path}"]
        assert bg_hits and all(code in (200, 206) for code in bg_hits), (bg_hits, tracker.media_hits)
        hint = surface.locator("details.recolo-hint")
        summary = hint.locator("summary")
        body = hint.locator(".recolo-hint-body")
        summary.wait_for(state="visible")
        assert not body.is_visible() and not surface.locator(".rc-audio-play").is_visible()
        page.keyboard.press("r")
        assert page.evaluate("() => window.playedClips.length") == 0
        summary.press("Enter")
        body.wait_for(state="visible")
        assert "Answer" in body.inner_text()
        body.locator(".rc-audio-play").press("Enter")
        page.wait_for_function("() => window.playedClips.length === 1")
        summary.press("Space")
        body.wait_for(state="hidden")
        page.wait_for_function("() => window.playedClips[0].paused")
        assert not page.evaluate("() => window.__RECOLO__.store.get().review.revealed")
        summary.click()
        body.wait_for(state="visible")
        card = page.evaluate("() => window.__RECOLO__.store.get().vault.active_card")
        graded, _, _ = rpc_http(base_url, "review.commit", {
            "card_uid": card["card_uid"], "expected_revision": card["revision"],
            "rating": 3, "deck_prefix": deck["full_path"],
        })
        assert graded["active_card"]["card_uid"] != card["card_uid"]
        page.evaluate("""() => {
            const {actions, store} = window.__RECOLO__;
            return actions.setTheme(store.get().theme === 'dark' ? 'light' : 'dark');
        }""")
        page.wait_for_function("uid => window.__RECOLO__.store.get().vault.active_card?.card_uid === uid",
                               arg=graded["active_card"]["card_uid"])
        summary.wait_for(state="visible")
        body.wait_for(state="hidden")
        tracker.assert_clean("template image, hint and cross-device review")
        return {"template_image": "PASS", "template_css_media": "PASS", "field_image_entity": "PASS",
                "collapsed_hint": "PASS", "cross_device_review": "PASS"}
    finally:
        context.close()


def verify_layout_reachability(browser: Browser, base_url: str) -> dict[str, str]:
    """Verify long review actions stay reachable without scrolling and mobile settings work."""
    context = browser.new_context(viewport={"width": 1366, "height": 768})
    page = context.new_page()
    page.set_default_timeout(12_000)
    tracker = SessionTracker(base_url)
    tracker.attach(page)
    reachability_js = """(selectors) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const tabbar = document.querySelector('.mobile-tabbar');
        const tabStyle = tabbar ? getComputedStyle(tabbar) : null;
        const tabVisible = Boolean(
            tabbar && tabStyle && tabStyle.display !== 'none' && tabStyle.visibility !== 'hidden'
        );
        const bottomLimit = tabVisible ? Math.min(vh, tabbar.getBoundingClientRect().top) : vh;
        const failures = [];
        for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (!el) { failures.push(`${sel}: missing`); continue; }
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) {
                failures.push(`${sel}: empty rect ${Math.round(r.width)}x${Math.round(r.height)}`);
                continue;
            }
            if (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > bottomLimit + 1) {
                failures.push(
                    `${sel}: rect y=${Math.round(r.top)}..${Math.round(r.bottom)} ` +
                    `x=${Math.round(r.left)}..${Math.round(r.right)} outside ` +
                    `(0..${vw}, 0..${Math.round(bottomLimit)})`
                );
                continue;
            }
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const hit = document.elementFromPoint(cx, cy);
            if (!hit || (!el.contains(hit) && hit !== el)) {
                const desc = hit ? `${hit.tagName}#${hit.id}.${hit.className}` : 'null';
                failures.push(`${sel}: occluded at (${Math.round(cx)},${Math.round(cy)}) by ${desc}`);
            }
        }
        return { failures, bottomLimit, vh, vw, tabVisible };
    }"""
    inject_long_js = """() => {
        const surface = document.querySelector('#review-card-surface');
        if (!surface) return;
        surface.querySelectorAll('[data-e2e-long-filler="1"]').forEach(el => el.remove());
        const filler = document.createElement('div');
        filler.dataset.e2eLongFiller = '1';
        for (let i = 0; i < 28; i++) {
            const p = document.createElement('p');
            p.textContent = `Long review layout stress line ${i + 1}: ` + 'cache-line '.repeat(12);
            filler.appendChild(p);
        }
        surface.appendChild(filler);
    }"""
    remove_long_js = """() => {
        document.querySelectorAll('[data-e2e-long-filler="1"]').forEach(el => el.remove());
    }"""
    wait_paint_js = "() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"
    scroll_end_check_js = """() => {
        const last = document.querySelector('#review-card-surface [data-e2e-long-filler="1"] p:last-child');
        if (!last) return 'missing last filler paragraph';
        let scroller = last.parentElement;
        while (scroller && scroller !== document.body && scroller !== document.documentElement) {
            const oy = getComputedStyle(scroller).overflowY;
            if (/(auto|scroll)/.test(oy) && scroller.scrollHeight > scroller.clientHeight + 1) break;
            scroller = scroller.parentElement;
        }
        const useWin = !scroller || scroller === document.body || scroller === document.documentElement;
        if (useWin) window.scrollTo(0, document.documentElement.scrollHeight);
        else scroller.scrollTop = scroller.scrollHeight;
        const range = document.createRange();
        range.selectNodeContents(last);
        const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0);
        const lr = rects.length ? rects[rects.length - 1] : last.getBoundingClientRect();
        const tab = document.querySelector('.mobile-tabbar');
        const tabVis = Boolean(tab && getComputedStyle(tab).display !== 'none' && getComputedStyle(tab).visibility !== 'hidden');
        const vh = window.innerHeight;
        const topLim = useWin ? 0 : Math.max(0, scroller.getBoundingClientRect().top);
        const botLim = Math.min(vh, tabVis ? tab.getBoundingClientRect().top : vh,
                                useWin ? vh : scroller.getBoundingClientRect().bottom);
        if (lr.height <= 0 || lr.top < topLim - 1 || lr.bottom > botLim + 1) {
            return `last line y=${Math.round(lr.top)}..${Math.round(lr.bottom)} outside (${Math.round(topLim)}..${Math.round(botLim)})`;
        }
        const cx = Math.min(window.innerWidth - 2, Math.max(2, lr.left + Math.min(lr.width / 2, 40)));
        const cy = lr.top + lr.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || (!last.contains(hit) && hit !== last)) {
            return `last line occluded at (${Math.round(cx)},${Math.round(cy)}) by ${hit ? hit.tagName + '#' + hit.id : 'null'}`;
        }
        return '';
    }"""
    section_overflow_js = """() => {
        const vw = window.innerWidth;
        const bad = [];
        for (const sec of document.querySelectorAll('[data-settings-section]')) {
            const sr = sec.getBoundingClientRect();
            const id = sec.dataset.settingsSection || 'unknown';
            if (sec.scrollWidth > sec.clientWidth + 1 || sr.right > vw + 1 || sr.left < -1) {
                bad.push(`section[${id}] scroll=${sec.scrollWidth}/${sec.clientWidth} x=${Math.round(sr.left)}..${Math.round(sr.right)}`);
            }
            for (const ctrl of sec.querySelectorAll('button,input,select,textarea,a')) {
                const cr = ctrl.getBoundingClientRect();
                if (cr.width <= 0 || cr.height <= 0) continue;
                if (cr.right > sr.right + 2 || cr.left < sr.left - 2) {
                    bad.push(`section[${id}] control ${ctrl.tagName}#${ctrl.id} x=${Math.round(cr.left)}..${Math.round(cr.right)} > ${Math.round(sr.left)}..${Math.round(sr.right)}`);
                }
            }
        }
        return bad;
    }"""
    def assert_settings_jump(sec_id: str) -> None:
        nav_btn = page.locator(f'[data-settings-jump="{sec_id}"]')
        nav_btn.click()
        page.wait_for_function(
            "id => document.querySelector(`[data-settings-jump=\"${id}\"]`)?.getAttribute('aria-current') === 'location'",
            arg=sec_id,
        )
        page.wait_for_function(
            """id => {
                const h = document.querySelector(`[data-settings-section="${id}"] .settings-section-title`);
                if (!h) return false;
                const r = h.getBoundingClientRect();
                const tab = document.querySelector('.mobile-tabbar');
                const bot = tab && getComputedStyle(tab).display !== 'none'
                    ? Math.min(window.innerHeight, tab.getBoundingClientRect().top) : window.innerHeight;
                const cx = r.left + Math.min(r.width / 2, 40);
                const cy = r.top + r.height / 2;
                const hit = document.elementFromPoint(cx, cy);
                return r.top >= -1 && r.bottom <= bot + 1 && hit && (h.contains(hit) || hit === h);
            }""",
            arg=sec_id,
        )
    try:
        # 1. Long card action reachability WITHOUT scrolling buttons into view
        for w, h in [(1366, 768), (375, 667), (844, 390)]:
            vp = f"{w}x{h}"
            page.set_viewport_size({"width": w, "height": h})
            page.goto(base_url + "/review", wait_until="domcontentloaded")
            page.locator("#review-card-surface").wait_for(state="visible")
            page.locator("#btn-show-answer").wait_for(state="visible")
            page.evaluate(inject_long_js)
            page.evaluate(wait_paint_js)
            front_check = page.evaluate(reachability_js, ["#btn-show-answer"])
            assert not front_check["failures"], f"Review front @ {vp}: {front_check}"

            page.locator("#btn-show-answer").click()
            page.locator(".rating-btn").first.wait_for(state="visible")
            page.evaluate(inject_long_js)
            page.evaluate(wait_paint_js)
            rating_selectors = ["#btn-rate-1", "#btn-rate-2", "#btn-rate-3", "#btn-rate-4"]
            assert page.locator(".rating-btn").count() == 4, f"Expected 4 .rating-btn @ {vp}"
            back_check = page.evaluate(reachability_js, rating_selectors)
            assert not back_check["failures"], f"Review ratings @ {vp}: {back_check}"
            # Scroll real scrollable ancestor to the end: last line must be visible & ratings still clickable
            scroll_err = page.evaluate(scroll_end_check_js)
            assert not scroll_err, f"Review scroll-to-end @ {vp}: {scroll_err}"
            after_scroll = page.evaluate(reachability_js, rating_selectors)
            assert not after_scroll["failures"], f"Review ratings after scroll @ {vp}: {after_scroll}"
            page.evaluate(remove_long_js)

        # 2. Mobile settings overflow, section jumps, live toggles + restore, and backup reachability
        page.set_viewport_size({"width": 375, "height": 667})
        page.goto(base_url + "/settings", wait_until="domcontentloaded")
        page.locator('[data-settings-page="1"] .settings-section').first.wait_for(state="visible")
        orig = page.evaluate(
            """() => ({
                lang: document.documentElement.lang,
                theme: document.documentElement.dataset.theme,
                motion: document.documentElement.dataset.motion,
            })"""
        )
        assert_zero_overflow(page, "settings-mobile-initial", "375x667")
        init_sec_bad = page.evaluate(section_overflow_js)
        assert not init_sec_bad, f"Settings section overflow (initial): {init_sec_bad}"
        nav_jumps_js = """() => {
            const btns = Array.from(document.querySelectorAll('[data-settings-jump]'));
            if (btns.length !== 4) return [`expected 4 [data-settings-jump], got ${btns.length}`];
            const vw = window.innerWidth;
            const nav = btns[0].parentElement;
            const nr = nav ? nav.getBoundingClientRect() : { left: 0, right: vw };
            const leftLim = Math.max(0, nr.left);
            const rightLim = Math.min(vw, nr.right);
            const bad = [];
            for (const b of btns) {
                const r = b.getBoundingClientRect();
                if (r.width <= 0 || r.left < leftLim - 1 || r.right > rightLim + 1) {
                    bad.push(`${b.dataset.settingsJump} x=${Math.round(r.left)}..${Math.round(r.right)} outside (${Math.round(leftLim)}..${Math.round(rightLim)})`);
                }
            }
            return bad;
        }"""
        row_info_width_js = """() => {
            const bad = [];
            for (const el of document.querySelectorAll('.settings-row-info')) {
                if (getComputedStyle(el).display === 'none' || !el.offsetParent) continue;
                const r = el.getBoundingClientRect();
                if (r.width < 90) {
                    const label = (el.querySelector('.settings-row-label')?.textContent || el.textContent || '').trim().slice(0, 48);
                    bad.push(`"${label}" ${Math.round(r.width)}x${Math.round(r.height)} (client=${el.clientWidth})`);
                }
            }
            return bad;
        }"""
        init_nav_bad = page.evaluate(nav_jumps_js)
        assert not init_nav_bad, f"Settings jump nav clipped @ 375x667: {init_nav_bad}"

        def is_settings_update(resp: Response) -> bool:
            if not (resp.url.endswith("/api/rpc") and resp.request.method == "POST"):
                return False
            data = json.loads(resp.request.post_data or "{}")
            return data.get("method") == "settings.update"

        def apply_setting(selector: str, wait_js: str, wait_arg: Any) -> None:
            with page.expect_response(is_settings_update) as resp_info:
                page.locator(selector).click()
            resp = resp_info.value
            assert resp.status == 200 and resp.json().get("ok") is True, (
                f"settings.update failed for {selector}: HTTP {resp.status}"
            )
            page.wait_for_function(wait_js, arg=wait_arg)

        # Enable reduced motion before jumping so scrolling settles deterministically
        if orig["motion"] != "reduced":
            apply_setting("#toggle-reduced-motion", "m => document.documentElement.dataset.motion === m", "reduced")
        assert_settings_jump("data")
        # Check backup export reachability immediately on the data section using a fresh DOM lookup
        page.evaluate(
            """() => {
                const el = document.querySelector('#btn-settings-backup-export');
                if (!el) throw new Error('missing #btn-settings-backup-export');
                const r = el.getBoundingClientRect();
                const tab = document.querySelector('.mobile-tabbar');
                const bot = tab && getComputedStyle(tab).display !== 'none'
                    ? Math.min(window.innerHeight, tab.getBoundingClientRect().top) : window.innerHeight;
                if (r.top < 0 || r.bottom > bot) el.scrollIntoView({ block: 'center', behavior: 'instant' });
            }"""
        )
        page.evaluate(wait_paint_js)
        backup_check = page.evaluate(reachability_js, ["#btn-settings-backup-export"])
        assert not backup_check["failures"], f"Settings backup @ 375x667: {backup_check}"
        assert_settings_jump("appearance")

        apply_setting('[data-set-lang="en"]', "l => document.documentElement.lang === l", "en")
        apply_setting('[data-set-theme="dark"]', "t => document.documentElement.dataset.theme === t", "dark")
        assert_zero_overflow(page, "settings-mobile-en-dark", "375x667")
        sec_bad = page.evaluate(section_overflow_js)
        assert not sec_bad, f"Settings section overflow (en-dark): {sec_bad}"

        # At 960x540 (default sidebar width), ensure no .settings-row-info collapses to narrow vertical text
        page.set_viewport_size({"width": 960, "height": 540})
        page.evaluate(wait_paint_js)
        narrow_rows = page.evaluate(row_info_width_js)
        assert not narrow_rows, f"Settings .settings-row-info collapsed @ 960x540 (en-dark): {narrow_rows}"

        page.set_viewport_size({"width": 375, "height": 667})
        page.evaluate(wait_paint_js)
        end_nav_bad = page.evaluate(nav_jumps_js)
        assert not end_nav_bad, f"Settings jump nav clipped @ 375x667 (en-dark): {end_nav_bad}"

        # Restore original preferences and wait for each settings.update response
        if orig["motion"] != "reduced":
            apply_setting("#toggle-reduced-motion", "m => document.documentElement.dataset.motion === m", orig["motion"])
        orig_theme = "dark" if orig["theme"] == "dark" else "light"
        apply_setting(f'[data-set-theme="{orig_theme}"]', "t => document.documentElement.dataset.theme === t", orig["theme"])
        orig_lang_btn = "en" if orig["lang"] == "en" else "zh"
        apply_setting(f'[data-set-lang="{orig_lang_btn}"]', "l => document.documentElement.lang === l", orig["lang"])
        restored = page.evaluate(
            """() => ({
                lang: document.documentElement.lang,
                theme: document.documentElement.dataset.theme,
                motion: document.documentElement.dataset.motion,
            })"""
        )
        assert restored == orig, f"Preferences not restored: {restored} != {orig}"

        tracker.assert_clean("review and settings layout reachability")
        return {"review_action_reachability": "PASS", "settings_mobile_reachability": "PASS"}
    finally:
        context.close()


def run_engine_suite(
    engine_name: str,
    browser: Browser,
    base_url: str,
    capture_screenshots: bool,
    screenshots_dir: Path,
) -> dict[str, Any]:
    results: dict[str, str] = {}
    notes: list[str] = []
    screenshots_saved: list[str] = []

    def snap(page: Page, filename: str) -> None:
        if not capture_screenshots:
            return
        wait_for_fonts_and_paint(page, 220)
        out = screenshots_dir / filename
        page.screenshot(path=str(out), full_page=False)
        screenshots_saved.append(str(out))

    context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
    page = context.new_page()
    page.set_default_timeout(12_000)
    tracker = SessionTracker(base_url)
    tracker.attach(page)

    try:
        # =====================================================================
        # 1. DECKS HOME (1440x900 Light/ZH, Grid/List, Search, Inline Create + Reload)
        # =====================================================================
        page.goto(base_url, wait_until="domcontentloaded")
        page.locator(".deck-card").first.wait_for(state="visible")
        initial_deck_count = page.locator(".deck-card").count()
        assert initial_deck_count >= 4, f"Expected >=4 seeded decks, found {initial_deck_count}"

        # Confirm seeded bilingual decks exist
        deck_texts = page.locator(".deck-grid").inner_text()
        for expected_name in ["日语", "英语词源", "系统架构", "线性代数"]:
            assert expected_name in deck_texts, f"Seeded deck '{expected_name}' not visible on Decks Home"

        # Confirm desktop topbar hides mobile menu button cleanly
        assert not page.locator("#btn-mobile-menu").is_visible(), "#btn-mobile-menu should be hidden on 1440x900 desktop"

        # Screenshot: decks-light.png (1440x900 Light, ZH)
        snap(page, "decks-light.png")

        # Grid -> List -> Grid toggle
        page.locator('[data-deck-view="list"]').click()
        page.locator(".deck-list .deck-row").first.wait_for(state="visible")
        list_rows = page.locator(".deck-list .deck-row").count()
        assert list_rows >= 4, f"Expected >=4 rows in list view, got {list_rows}"

        page.locator('[data-deck-view="grid"]').click()
        page.locator(".deck-grid .deck-card").first.wait_for(state="visible")

        # Deck search filter
        page.locator("#deck-search").fill("数学")
        page.wait_for_function(
            "(orig) => document.querySelectorAll('.deck-card').length > 0 && document.querySelectorAll('.deck-card').length < orig",
            arg=initial_deck_count,
        )
        filtered_text = page.locator(".deck-grid").inner_text()
        assert "数学" in filtered_text or "线性代数" in filtered_text
        page.locator('[data-action="clear-deck-search"]').click()
        page.wait_for_function(
            "(orig) => document.querySelectorAll('.deck-card').length === orig",
            arg=initial_deck_count,
        )

        # Inline New Deck creation + persistence across reload
        test_deck_name = f"E2E验证组-{engine_name}"
        page.locator("#btn-new-deck").click()
        page.locator("#inline-create-deck-form").wait_for(state="visible")
        page.locator("#new-deck-name").fill(test_deck_name)
        page.locator('#inline-create-deck-form button[type="submit"]').click()
        page.locator(f'[data-deck-card="{test_deck_name}"]').wait_for(state="visible")

        # Reload and verify persisted in SQLite
        page.reload(wait_until="domcontentloaded")
        page.locator(f'[data-deck-card="{test_deck_name}"]').wait_for(state="visible")

        # Delete temporary E2E deck via #popover-root portal + confirm modal (hard assertion)
        page.locator(f'[data-deck-card="{test_deck_name}"] [data-popover-toggle]').click()
        delete_item = page.locator('#popover-root .popover-menu [data-deck-act="delete"]')
        delete_item.wait_for(state="visible", timeout=3500)
        delete_item.click()
        confirm_btn = page.locator('.modal-dialog [data-action="confirm"]')
        confirm_btn.wait_for(state="visible", timeout=3500)
        confirm_btn.click()
        page.locator(f'[data-deck-card="{test_deck_name}"]').wait_for(state="detached", timeout=5000)
        # Reload to verify deletion persisted rather than only optimistic UI removal
        page.reload(wait_until="domcontentloaded")
        page.locator(".deck-card").first.wait_for(state="visible")
        assert page.locator(f'[data-deck-card="{test_deck_name}"]').count() == 0, (
            f"Deleted deck '{test_deck_name}' reappeared after reload"
        )
        assert page.locator(".deck-card").count() == initial_deck_count, (
            f"Expected {initial_deck_count} decks after reload, got {page.locator('.deck-card').count()}"
        )
        results["decks_popover_delete"] = "PASS"

        # Custom Study modal open + Escape close
        page.locator("#btn-custom-study").click()
        page.locator(".modal-dialog .custom-study-option").first.wait_for(state="visible")
        page.keyboard.press("Escape")
        page.locator(".modal-dialog").wait_for(state="detached")
        results["decks_home"] = "PASS"

        # =====================================================================
        # 2. ACTIVE REVIEW (Math KaTeX, Focus Mode, Audio /media/chime.wav,
        #    Type-Answer, Rating Persistence + Reload, Undo, Bury, Suspend)
        # =====================================================================
        # 2a. Math deck -> KaTeX + Focus Mode
        page.locator('[data-study-deck="数学::线性代数"]').click()
        page.locator("#review-card-surface").wait_for(state="visible")
        page.locator("#btn-show-answer").wait_for(state="visible")
        page.wait_for_function("() => document.querySelectorAll('#review-card-surface .katex').length > 0")
        front_katex = page.locator("#review-card-surface .katex").count()
        front_katex_err = page.locator("#review-card-surface .katex-error").count()
        assert front_katex >= 1 and front_katex_err == 0, f"Math front KaTeX error: katex={front_katex}, err={front_katex_err}"
        front_txt = page.locator("#review-card-surface").inner_text()
        assert "**" not in front_txt, f"Unparsed raw '**' Markdown found on math card: {front_txt!r}"

        # Screenshot: review-light.png (Light mode math front)
        snap(page, "review-light.png")

        # Flip card with Space key
        page.keyboard.press("Space")
        page.locator("#btn-rate-3").wait_for(state="visible")
        page.wait_for_function("() => document.querySelectorAll('#review-card-surface .katex').length > 0")
        back_katex = page.locator("#review-card-surface .katex").count()
        back_katex_err = page.locator("#review-card-surface .katex-error").count()
        assert back_katex >= 2 and back_katex_err == 0, f"Math back KaTeX error: katex={back_katex}, err={back_katex_err}"

        # Dark mode screenshot of revealed KaTeX math card
        page.locator("#btn-theme").click()
        page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'")
        snap(page, "review-dark-math.png")

        # Focus Mode (F -> Esc)
        page.keyboard.press("f")
        page.locator("#app.is-focus").wait_for(state="visible")
        page.locator("#btn-exit-focus").wait_for(state="visible")
        assert page.locator("#focus-progress").is_visible(), "Focus progress hairline not visible"
        snap(page, "review-focus.png")

        page.keyboard.press("Escape")
        page.wait_for_function("() => !document.getElementById('app').classList.contains('is-focus')")
        page.locator("#btn-focus").wait_for(state="visible")

        # Switch back to Light theme
        page.locator("#btn-theme").click()
        page.wait_for_function("() => document.documentElement.dataset.theme === 'light'")

        # 2b. Audio card verification on 外语::日语 (chime.wav 200/206) + Type-Answer check
        page.locator('.sidebar-decks [data-select-deck="外语::日语"]').click()
        page.locator("#review-card-surface").wait_for(state="visible")
        page.wait_for_function(
            "() => (document.querySelector('.review-deck-crumb')?.textContent || '').includes('日语')"
        )
        # Check whether active card in 外语::日语 has audio or type-answer
        audio_pills = page.locator("#review-card-surface .rc-audio-pill").count()
        if audio_pills == 0:
            # Reveal to check back audio or check 外语::英语词源
            page.locator("#btn-show-answer").click()
            page.locator("#btn-rate-3").wait_for(state="visible")
            audio_pills = page.locator("#review-card-surface .rc-audio-pill").count()
        if audio_pills == 0:
            page.locator('.sidebar-decks [data-select-deck="外语::英语词源"]').click()
            page.wait_for_function(
                "() => (document.querySelector('.review-deck-crumb')?.textContent || '').includes('英语词源')"
            )
            audio_pills = page.locator("#review-card-surface .rc-audio-pill").count()

        assert audio_pills >= 1, "Expected at least one audio pill (.rc-audio-pill) on seeded audio deck"
        # Ensure browser loads /media/chime.wav (clicking play triggers media fetch even if browser defers preload)
        page.locator("#review-card-surface .rc-audio-play").first.click()
        page.wait_for_timeout(350)
        # Pause audio again so it doesn't interfere
        if page.locator("#review-card-surface .rc-audio-pill.is-playing").count() > 0:
            page.locator("#review-card-surface .rc-audio-play").first.click()

        chime_hits = [st for u, st in tracker.media_hits if "chime.wav" in u]
        valid_chime = [st for st in chime_hits if st in (200, 206)]
        bad_chime = [st for st in chime_hits if st not in (0, 200, 206)]
        assert not bad_chime, f"Unexpected /media/chime.wav status: {chime_hits}"
        if not valid_chime:
            # Some headless builds may defer HTMLAudioElement network fetch;
            # verify audio asset fetch from page origin directly and note it.
            src_status = page.evaluate(
                "async () => { const r = await fetch('/media/chime.wav'); return r.status; }"
            )
            assert src_status in (200, 206), f"Page fetch /media/chime.wav failed with {src_status}"
            notes.append(f"{engine_name}: audio element deferred media fetch; page fetch /media/chime.wav={src_status}")

        # 2c. Type-Answer verification: test via UI if reachable AND via review.render RPC
        # Find a Type-Answer card via browser.query
        bq_type, _, _ = rpc_http(base_url, "browser.query", {"query": "penumbra", "limit": 5})
        if not bq_type.get("rows"):
            bq_type, _, _ = rpc_http(base_url, "browser.query", {"query": "一期一会", "limit": 5})
        assert bq_type.get("rows"), "Expected seeded Type-Answer card in demo vault"
        type_card_uid = bq_type["rows"][0]["card_uid"]
        # Verify exact match + mismatch via review.render RPC
        rr_exact, _, _ = rpc_http(base_url, "review.render", {"card_uid": type_card_uid, "typed_answer": "penumbra"})
        assert rr_exact.get("exact_match") is True, f"Expected exact_match=True for 'penumbra', got {rr_exact}"
        rr_miss, _, _ = rpc_http(base_url, "review.render", {"card_uid": type_card_uid, "typed_answer": "penumbro"})
        assert rr_miss.get("exact_match") is False, f"Expected exact_match=False for 'penumbro', got {rr_miss}"
        assert "recolo-type-diff" in rr_miss.get("back_html", ""), "Expected diff HTML in review.render back_html"

        # Also exercise Type-Answer live in Review UI if present on 外语::日语 or 外语::英语词源
        type_ui_tested = False
        for dpath, answer_guess in [("外语::日语", "いちごいち"), ("外语::英语词源", "penumbra")]:
            page.locator(f'.sidebar-decks [data-select-deck="{dpath}"]').click()
            page.wait_for_timeout(250)
            if page.locator("#type-answer-input").count() > 0:
                page.locator("#type-answer-input").fill(answer_guess)
                page.locator("#btn-type-submit").click()
                page.locator(".type-feedback-bar").wait_for(state="visible")
                snap(page, "qa-type-audio.png")
                type_ui_tested = True
                break
        if not type_ui_tested:
            notes.append(f"{engine_name}: Type-Answer verified via review.render RPC (due non-type cards queued first)")

        # 2d. Rate card (#btn-rate-3) -> verify studied_today & remaining counts update AND persist across reload!
        page.locator('.sidebar-decks [data-select-deck=""]').click()
        page.locator("#btn-show-answer").wait_for(state="visible")
        st_before, _, _ = rpc_http(base_url, "vault.state", {"deck_prefix": "", "include_review": True})
        before_uid = st_before["active_card"]["card_uid"]
        before_studied = int(st_before["study_day"]["studied_today"])
        before_rem_obj = st_before["active_card"]["queue_remaining"]
        before_rem_total = int(before_rem_obj["due"]) + int(before_rem_obj["learning"]) + int(before_rem_obj["new"])

        page.locator("#btn-show-answer").click()
        page.locator("#btn-rate-3").wait_for(state="visible")
        page.locator("#btn-rate-3").click()

        page.wait_for_function(
            "(prevUid) => window.__RECOLO__?.store?.get()?.vault?.active_card?.card_uid !== prevUid",
            arg=before_uid,
        )
        st_after, _, _ = rpc_http(base_url, "vault.state", {"deck_prefix": "", "include_review": True})
        after_studied = int(st_after["study_day"]["studied_today"])
        after_rem_obj = st_after["active_card"]["queue_remaining"]
        after_rem_total = int(after_rem_obj["due"]) + int(after_rem_obj["learning"]) + int(after_rem_obj["new"])
        assert after_studied == before_studied + 1, f"studied_today did not increment: {before_studied} -> {after_studied}"
        assert after_rem_total == before_rem_total - 1, f"remaining did not decrement: {before_rem_total} -> {after_rem_total}"

        # Reload and confirm persistence in BOTH Review & Decks Home!
        page.reload(wait_until="domcontentloaded")
        page.locator("#review-card-surface").wait_for(state="visible")
        st_reloaded, _, _ = rpc_http(base_url, "vault.state", {"deck_prefix": "", "include_review": True})
        assert int(st_reloaded["study_day"]["studied_today"]) == before_studied + 1
        assert st_reloaded["active_card"]["card_uid"] != before_uid
        assert st_reloaded["can_undo"] is True

        # Check Decks Home displays persisted studied_today
        page.locator("#nav-decks").click()
        page.locator(".hero-metrics .pill-done").wait_for(state="visible")
        hero_done_text = page.locator(".hero-metrics .pill-done").inner_text()
        assert str(before_studied + 1) in hero_done_text, f"Expected {before_studied + 1} in hero done pill, got '{hero_done_text}'"

        # Return to Review and Undo via Ctrl+Z (or #btn-undo)
        page.locator("#nav-review").click()
        page.locator("#btn-undo").wait_for(state="visible")
        # Repeated keydown must not generate an undo request between cards.
        page.evaluate("""() => {
            window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'z', code: 'KeyZ', ctrlKey: true, repeat: true, cancelable: true,
            }));
        }""")
        page.keyboard.press("Control+z")
        page.wait_for_function(
            "(origUid) => window.__RECOLO__?.store?.get()?.vault?.active_card?.card_uid === origUid",
            arg=before_uid,
        )
        st_undone, _, _ = rpc_http(base_url, "vault.state", {"deck_prefix": "", "include_review": True})
        assert int(st_undone["study_day"]["studied_today"]) == before_studied, "Undo did not restore studied_today"

        # Bury & Suspend
        bury_uid = st_undone["active_card"]["card_uid"]
        page.locator("#btn-bury").click()
        page.wait_for_function(
            "(uid) => window.__RECOLO__?.store?.get()?.vault?.active_card?.card_uid !== uid",
            arg=bury_uid,
        )
        bq_buried, _, _ = rpc_http(base_url, "browser.query", {"state": "buried", "limit": 20})
        assert any(r["card_uid"] == bury_uid for r in bq_buried["rows"]), "Buried card not found in buried query"

        st_post_bury, _, _ = rpc_http(base_url, "vault.state", {"deck_prefix": "", "include_review": True})
        suspend_uid = st_post_bury["active_card"]["card_uid"]
        page.locator("#btn-suspend").click()
        page.wait_for_function(
            "(uid) => window.__RECOLO__?.store?.get()?.vault?.active_card?.card_uid !== uid",
            arg=suspend_uid,
        )
        bq_susp, _, _ = rpc_http(base_url, "browser.query", {"state": "suspended", "limit": 20})
        assert any(r["card_uid"] == suspend_uid for r in bq_susp["rows"]), "Suspended card not found in suspended query"

        results["active_review"] = "PASS"

        # =====================================================================
        # 3. CARD BROWSER + LIVE INSPECTOR + MULTI-SELECT BULK BAR
        # =====================================================================
        page.locator("#nav-browser").click()
        page.locator("tbody[data-browser-tbody] tr[data-card-uid]").first.wait_for(state="visible")
        all_rows_count = page.locator("tbody[data-browser-tbody] tr[data-card-uid]").count()
        assert all_rows_count >= 15, f"Expected >=15 cards in browser, found {all_rows_count}"

        # Search filter
        page.locator("#browser-search").fill("SQLite")
        page.wait_for_function(
            "(orig) => { const rows = document.querySelectorAll('tbody[data-browser-tbody] tr[data-card-uid]'); return rows.length > 0 && rows.length < orig; }",
            arg=all_rows_count,
        )
        assert "SQLite" in page.locator("tbody[data-browser-tbody]").inner_text()
        page.locator('[data-action="clear-browser-search"]').click()
        page.wait_for_function(
            "(orig) => document.querySelectorAll('tbody[data-browser-tbody] tr[data-card-uid]').length === orig",
            arg=all_rows_count,
        )

        # Loading ends before the animation-frame render. Check row identity,
        # not just the row count, before acting on a newly sorted table.
        def wait_for_browser_rows(state: str, sort_by: str | None = None) -> None:
            page.wait_for_function(
                """([filter, sort]) => {
                    const b = window.__RECOLO__.store.get().browser;
                    const rows = document.querySelectorAll('tbody[data-browser-tbody] tr[data-card-uid]');
                    return b.state === filter && (!sort || b.sortBy === sort) && !b.loading &&
                        rows.length > 0 && rows.length === b.rows.length &&
                        b.rows.every((card, i) => card.card_uid === rows[i].dataset.cardUid);
                }""",
                arg=[state, sort_by],
            )

        # Status chips (new, buried, suspended, all)
        for chip_state in ["new", "buried", "suspended", "all"]:
            page.locator(f'[data-browser-state="{chip_state}"]').click()
            page.locator(f'[data-browser-state="{chip_state}"].is-active').wait_for(state="visible")
            wait_for_browser_rows(chip_state)

        # Anki Search DSL quick pill toggle + column header sorting
        page.locator('[data-dsl-token="is:young"]').click()
        page.locator('[data-dsl-token="is:young"].is-active').wait_for(state="visible")
        page.locator('[data-dsl-token="is:young"]').click()
        page.wait_for_function(
            "(orig) => document.querySelectorAll('tbody[data-browser-tbody] tr[data-card-uid]').length === orig",
            arg=all_rows_count,
        )
        page.locator('[data-sort-col="title"]').click()
        page.locator('[data-sort-col="title"].is-sorted').wait_for(state="visible")
        wait_for_browser_rows("all", "title")
        page.locator('[data-sort-col="due"]').click()
        page.locator('[data-sort-col="due"].is-sorted').wait_for(state="visible")
        wait_for_browser_rows("all", "due")

        # Click a row that has review history so Inspector shows live preview + FSRS telemetry + history
        # Look for a row with a non-new state (e.g. pill-ok)
        reviewed_row = page.locator("tbody[data-browser-tbody] tr[data-card-uid]:has(.pill-ok)").first
        if reviewed_row.count() == 0:
            reviewed_row = page.locator("tbody[data-browser-tbody] tr[data-card-uid]").first
        first_uid = reviewed_row.get_attribute("data-card-uid")
        page.locator(f'tbody[data-browser-tbody] tr[data-card-uid="{first_uid}"] .col-card').click()
        page.locator("#app.inspector-open").wait_for(state="visible")
        page.locator("#inspector-card-surface").wait_for(state="visible")
        page.wait_for_function(
            """uid => window.__RECOLO__.store.get().browser.cardDetail?.card_uid === uid &&
                (document.getElementById('inspector-card-surface')?.innerText || '').trim().length > 0""",
            arg=first_uid,
        )
        assert page.locator(".inspector-telemetry-tile").count() == 4, "Expected 4 FSRS-7 telemetry tiles in Inspector"
        hist_count = page.locator(".inspector-history-item").count()
        assert hist_count >= 1, "Expected chronological review history items in Inspector for reviewed card"

        # Screenshot: browser-inspector.png
        snap(page, "browser-inspector.png")

        # Press ArrowDown -> active row & Inspector update live
        page.keyboard.press("ArrowDown")
        page.wait_for_function(
            "(prevUid) => { const tr = document.querySelector('tbody[data-browser-tbody] tr.is-active'); return tr && tr.getAttribute('data-card-uid') !== prevUid; }",
            arg=first_uid,
        )
        second_uid = page.locator("tbody[data-browser-tbody] tr.is-active").get_attribute("data-card-uid")
        assert second_uid != first_uid, "ArrowDown did not step browser selection"
        page.wait_for_function(
            "(uid) => window.__RECOLO__?.store?.get()?.browser?.cardDetail?.card_uid === uid",
            arg=second_uid,
        )

        # Multi-select checkboxes -> bulk bar appears
        page.locator("tbody[data-browser-tbody] [data-row-check]").nth(0).click()
        page.locator(".bulk-bar").wait_for(state="visible")
        page.locator("tbody[data-browser-tbody] [data-row-check]").nth(1).click()
        page.wait_for_function(
            "() => (document.querySelector('.bulk-count')?.textContent || '').includes('2')"
        )
        page.locator('[data-bulk-action="clear"]').click()
        page.locator(".bulk-bar").wait_for(state="detached")

        # Close Inspector for subsequent full-width screens
        page.locator("[data-inspector-close]").click()
        page.wait_for_function("() => !document.getElementById('app').classList.contains('inspector-open')")
        results["browser_inspector"] = "PASS"

        # =====================================================================
        # 4. LIVE SPLIT-PANE EDITOR (+ Cloze gating, KaTeX live preview, Stacked Both, Duplicate check, Save -> Browser)
        # =====================================================================
        page.locator("#btn-new-note").click()
        page.locator("#editor-field-0").wait_for(state="visible")

        # On Basic note type, + Cloze must be hidden / absent
        assert page.locator("#btn-insert-cloze").count() == 0, "+ Cloze button should be hidden on Basic note type"

        # Switch to Cloze note type -> + Cloze must appear
        cloze_opt = page.evaluate(
            """() => {
                const sel = document.getElementById('editor-notetype');
                if (!sel) return null;
                for (const opt of sel.options) {
                    if (/cloze|填空/i.test(opt.text) || /cloze/i.test(opt.value)) return opt.value;
                }
                return null;
            }"""
        )
        assert cloze_opt, "No Cloze note type option found in #editor-notetype"
        page.locator("#editor-notetype").select_option(cloze_opt)
        page.locator("#btn-insert-cloze").wait_for(state="visible")
        page.locator("#btn-insert-cloze").click()
        assert "{{c1::" in page.locator("#editor-field-0").input_value(), "Clicking + Cloze did not insert cloze syntax"

        # Switch back to Basic note type
        basic_opt = page.evaluate(
            """() => {
                const sel = document.getElementById('editor-notetype');
                if (!sel) return null;
                for (const opt of sel.options) {
                    if (/basic|基础/i.test(opt.text) && !/type|拼写|输入/i.test(opt.text)) return opt.value;
                }
                return sel.options[0]?.value || null;
            }"""
        )
        assert basic_opt, "No Basic note type option found"
        page.locator("#editor-notetype").select_option(basic_opt)
        page.wait_for_function("() => !document.getElementById('btn-insert-cloze')")

        unique_title = f"E2E质能方程-{engine_name}"
        front_prompt = f"**{unique_title}** — 狭义相对论质能等价关系：\n\n$$E = mc^2$$\n\n其中静止质量为 $m$，真空光速为 $c$。"
        page.locator("#editor-field-0").fill(front_prompt)
        page.locator("#editor-field-1").fill(
            "总相对论能量满足 $E^2 = (pc)^2 + (mc^2)^2$，当动量 $p = 0$ 时退化为 $E = mc^2$。"
        )
        page.locator("#editor-tag-input").fill("physics-e2e")
        page.locator("#editor-tag-input").press("Enter")
        page.locator(".tag-chip").first.wait_for(state="visible")

        # Wait for debounced Blood editor.preview -> real KaTeX HTML
        page.wait_for_function(
            "() => document.querySelectorAll('#editor-preview-surface .katex').length >= 2"
        )
        assert page.locator("#editor-preview-surface .katex-error").count() == 0, "KaTeX error in Editor live preview"

        # Test Stacked Both preview mode
        page.locator('[data-preview-side="both"]').click()
        page.locator("#editor-preview-surface .editor-preview-stack").wait_for(state="visible")
        page.locator('[data-preview-side="front"]').click()
        page.wait_for_function("() => !document.querySelector('#editor-preview-surface .editor-preview-stack')")

        # Screenshot: editor-split.png
        snap(page, "editor-split.png")

        # Save new note and verify debounced duplicate-front warning when re-typing same prompt
        page.locator("#editor-save").click()
        page.wait_for_function("() => (document.getElementById('editor-field-0')?.value || '') === ''")

        page.locator("#editor-field-0").fill(front_prompt)
        page.locator(".editor-dup-banner").wait_for(state="visible")
        page.locator("#editor-field-0").fill("")
        page.evaluate(
            "() => window.__RECOLO__.store.set(p => ({ ...p, editor: { ...p.editor, dirty: false, duplicateInfo: null } }))"
        )

        page.locator("#nav-browser").click()
        page.locator("#browser-search").fill(unique_title)
        page.wait_for_function(
            "(needle) => (document.querySelector('tbody[data-browser-tbody]')?.innerText || '').includes(needle)",
            arg=unique_title,
        )
        page.locator('[data-action="clear-browser-search"]').click()
        results["editor_split"] = "PASS"

        # =====================================================================
        # 5. STATISTICS STUDIO (4 tabs, SVG charts, Retention Matrix, FSRS Histograms, Tooltips)
        # =====================================================================
        page.locator("#nav-statistics").click()
        page.locator(".stats-kpi-card").first.wait_for(state="visible")

        # Overview tab: SVG bar charts + hover tooltip
        bar_groups = page.locator(".chart-svg .chart-bar-group:has(path.chart-bar)")
        assert bar_groups.count() >= 1, "No non-empty SVG bars rendered on Statistics Overview"
        bar_groups.first.hover()
        page.wait_for_function(
            "() => { const el = document.getElementById('tooltip-root'); return el && !el.hidden && el.innerText.trim().length > 0; }"
        )
        bar_tip_text = page.locator("#tooltip-root").inner_text().strip()
        assert len(bar_tip_text) >= 4, f"Unexpectedly short bar tooltip: {bar_tip_text!r}"
        page.mouse.move(10, 10)
        page.wait_for_timeout(120)
        snap(page, "stats-overview.png")

        # Calendar tab: monthly calendar + 365-day heatmap + tooltip + click calendar day
        page.locator('[data-stats-tab="calendar"]').click()
        page.locator(".calendar-grid .calendar-day").first.wait_for(state="visible")
        page.locator(".heatmap-grid .heatmap-cell").first.wait_for(state="visible")
        hm_count = page.locator(".heatmap-grid .heatmap-cell[data-select-day]").count()
        assert hm_count >= 300, f"Expected >=300 heatmap day cells, got {hm_count}"

        active_hm = page.locator(".heatmap-grid .heatmap-cell[data-tip].heat-2, .heatmap-grid .heatmap-cell[data-tip].heat-3, .heatmap-grid .heatmap-cell[data-tip].heat-4, .heatmap-grid .heatmap-cell[data-tip].heat-1").first
        if active_hm.count() == 0:
            active_hm = page.locator(".heatmap-grid .heatmap-cell[data-tip]").first
        active_hm.scroll_into_view_if_needed()
        active_hm.hover()
        page.wait_for_function(
            "() => { const el = document.getElementById('tooltip-root'); return el && !el.hidden && el.innerText.trim().length > 0; }"
        )
        hm_tip = page.locator("#tooltip-root").inner_text().strip()
        assert len(hm_tip) >= 6, f"Unexpected heatmap tooltip: {hm_tip!r}"

        # Click a calendar day that is not currently selected
        unselected_day = page.locator(".calendar-grid button.calendar-day[data-select-day]:not(.is-selected)").first
        target_iso = unselected_day.get_attribute("data-select-day")
        assert target_iso, "Calendar day missing data-select-day"
        unselected_day.click()
        page.wait_for_function(
            "(iso) => (document.querySelector('.calendar-detail-bar strong')?.textContent || '').trim() === iso",
            arg=target_iso,
        )
        page.mouse.move(10, 10)
        page.wait_for_timeout(120)
        snap(page, "stats-calendar.png")

        # Performance tab (True Retention matrix + Answer distribution + Hourly performance)
        page.locator('[data-stats-tab="performance"]').click()
        page.locator(".answer-dist-bar").wait_for(state="visible")
        page.locator(".retention-matrix-table").wait_for(state="visible")
        assert page.locator(".retention-matrix-table tbody tr").count() >= 3, "Expected >=3 True Retention matrix rows"
        assert page.locator(".answer-dist-seg").count() >= 1, "Empty answer distribution bar"
        assert page.locator(".chart-svg .chart-bar").count() >= 1, "Empty hourly performance chart"
        snap(page, "qa-stats-perf.png")
        page.locator('[data-hourly-mode="retention"]').click()
        page.locator('[data-hourly-mode="retention"].is-active').wait_for(state="visible")
        page.locator('[data-hourly-mode="reviews"]').click()

        # Cards tab (Maturity Donut + 4 FSRS-7 Histograms + exact sum == total_cards parity with buried card)
        page.locator('[data-stats-tab="cards"]').click()
        page.locator(".donut-svg .donut-segment").first.wait_for(state="visible")
        assert page.locator(".donut-svg .donut-segment").count() >= 2, "Expected >=2 maturity donut segments"
        assert page.locator(".chart-svg").count() >= 4, "Expected >=4 FSRS-7 memory distribution histograms on Cards tab"
        stats_data, _, _ = rpc_http(base_url, "stats.report", {"deck_prefix": "", "period_days": 30})
        mat = stats_data["maturity"]
        mat_sum = (
            int(mat["new_count"])
            + int(mat["learning"])
            + int(mat["young"])
            + int(mat["mature"])
            + int(mat["suspended"])
        )
        assert mat_sum == int(stats_data["total_cards"]), (
            f"Maturity sum mismatch with buried card: sum={mat_sum} != total_cards={stats_data['total_cards']} ({mat})"
        )
        snap(page, "stats-cards.png")
        results["statistics_studio"] = "PASS"

        # =====================================================================
        # 6. SETTINGS (FSRS-7 Calibration, Media Health Check, Dark/Light, EN/ZH, Reduced Motion)
        #    + SHORTCUTS MODAL (?) + COMMAND PALETTE (Ctrl+K, live card search, ArrowDown + Enter)
        # =====================================================================
        page.locator("#nav-settings").click()
        page.locator('[data-settings-page="1"]').wait_for(state="visible")

        # FSRS-7 on-device calibration evaluation & Vault Media Health Check
        page.locator("#btn-fsrs-evaluate").click()
        page.locator("[data-fsrs-eval-result]").wait_for(state="visible")
        page.locator("#btn-media-check").click()
        page.locator("[data-media-health-result]").wait_for(state="visible")
        results["settings_fsrs_and_media"] = "PASS"

        # Keyboard Shortcuts Cheat Sheet modal (#btn-shortcuts -> Escape)
        page.locator("#btn-shortcuts").click()
        page.locator(".modal-dialog .shortcuts-grid").wait_for(state="visible")
        page.keyboard.press("Escape")
        page.locator(".modal-dialog").wait_for(state="detached")
        results["shortcuts_modal"] = "PASS"

        # Switch to Dark mode -> screenshot settings-dark.png
        page.locator('[data-set-theme="dark"]').click()
        page.wait_for_function("() => document.documentElement.dataset.theme === 'dark'")
        snap(page, "settings-dark.png")

        # Command Palette in Dark mode -> screenshot palette-dark.png
        page.keyboard.press("Control+k")
        page.locator("#palette-input").wait_for(state="visible")
        page.wait_for_function("() => document.activeElement?.id === 'palette-input'", timeout=3000)
        snap(page, "palette-dark.png")

        total_palette_rows = page.locator(".palette-row").count()
        assert total_palette_rows >= 8, f"Expected >=8 command palette rows, got {total_palette_rows}"

        # Live global card search in Command Palette ("SQLite")
        page.locator("#palette-input").fill("SQLite")
        page.wait_for_function(
            "() => Array.from(document.querySelectorAll('.palette-row')).some(el => (el.textContent || '').includes('SQLite'))"
        )

        # Filter commands by typing
        page.locator("#palette-input").fill("browser")
        page.wait_for_function(
            "(orig) => { const n = document.querySelectorAll('.palette-row').length; return n >= 1 && n < orig; }",
            arg=total_palette_rows,
        )
        # Escape closes palette
        page.keyboard.press("Escape")
        page.locator("#palette-input").wait_for(state="detached")

        # Re-open palette, ArrowDown + Enter switches route
        page.keyboard.press("Control+k")
        page.locator("#palette-input").wait_for(state="visible")
        assert page.evaluate("document.activeElement?.id") == "palette-input", "Reopened palette missed focus"
        first_active = page.locator(".palette-row.is-active").get_attribute("data-palette-idx")
        page.keyboard.press("ArrowDown")
        page.wait_for_function(
            "(prev) => document.querySelector('.palette-row.is-active')?.getAttribute('data-palette-idx') !== prev",
            arg=first_active,
        )
        # Navigate to Review (index 1 in nav group is Review) via Enter
        page.keyboard.press("Enter")
        page.locator("#palette-input").wait_for(state="detached")
        page.wait_for_function("() => window.__RECOLO__?.store?.get()?.route === 'review'")
        assert not page.evaluate("window.__RECOLO__.store.get().review.revealed"), "Palette Enter revealed an answer"
        results["command_palette"] = "PASS"

        # Screenshot decks-dark.png (Dark, ZH, 1440x900)
        page.locator("#nav-decks").click()
        page.locator(".deck-card").first.wait_for(state="visible")
        snap(page, "decks-dark.png")

        # Settings persistence across reload (Dark + EN + Reduced Motion)
        page.locator("#nav-settings").click()
        page.locator('[data-settings-page="1"]').wait_for(state="visible")
        page.locator('[data-set-lang="en"]').click()
        page.wait_for_function("() => document.documentElement.lang === 'en'")
        page.locator("#toggle-reduced-motion").click()
        page.wait_for_function("() => document.documentElement.dataset.motion === 'reduced'")
        page.locator("#select-rollover-hour").select_option("0")
        page.wait_for_function("() => window.__RECOLO__.store.get().vault?.meta.rollover_hour === 0")

        page.reload(wait_until="domcontentloaded")
        page.locator('[data-settings-page="1"]').wait_for(state="visible")
        page.wait_for_function(
            """() => window.__RECOLO__.store.get().vault?.meta.rollover_hour === 0 &&
                document.getElementById('select-rollover-hour')?.value === '0'"""
        )
        persisted = page.evaluate(
            "() => ({ theme: document.documentElement.dataset.theme, lang: document.documentElement.lang, motion: document.documentElement.dataset.motion })"
        )
        assert persisted == {"theme": "dark", "lang": "en", "motion": "reduced"}, (
            f"Settings did not persist across reload: {persisted}"
        )

        # Light + EN Decks screenshot (decks-en.png)
        page.locator('[data-set-theme="light"]').click()
        page.wait_for_function("() => document.documentElement.dataset.theme === 'light'")
        page.locator("#toggle-reduced-motion").click()
        page.wait_for_function("() => document.documentElement.dataset.motion === 'normal'")
        page.locator("#nav-decks").click()
        page.locator(".deck-card").first.wait_for(state="visible")
        snap(page, "decks-en.png")

        # Switch back to ZH for mobile screenshots & clean state
        page.locator("#btn-lang").click()
        page.wait_for_function("() => document.documentElement.lang === 'zh-Hans'")
        results["settings_persistence"] = "PASS"

        # =====================================================================
        # 7. RESPONSIVE ZERO-OVERFLOW CHECK (1440x900, 768x1024, 390x844 + Mobile Drawer)
        # =====================================================================
        routes_to_check = ["decks", "review", "browser", "editor", "statistics", "settings"]
        viewports = [("desktop", 1440, 900), ("tablet", 768, 1024), ("mobile", 390, 844)]

        for vp_name, w, h in viewports:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(120)
            for route in routes_to_check:
                page.evaluate("(r) => window.__RECOLO__.actions.navigate(r)", route)
                page.wait_for_timeout(260)
                if route == "statistics":
                    page.locator('[data-stats-page="1"]').wait_for(state="visible")
                elif route == "browser":
                    page.locator('[data-browser-page="1"]').wait_for(state="visible")
                elif route == "decks":
                    page.locator('[data-decks-page="1"]').wait_for(state="visible")
                elif route == "editor":
                    page.locator('[data-editor-page="1"]').wait_for(state="visible")
                elif route == "settings":
                    page.locator('[data-settings-page="1"]').wait_for(state="visible")
                assert_zero_overflow(page, route, f"{vp_name}({w}x{h})")

                if vp_name == "mobile" and route == "decks":
                    assert page.locator("#mobile-tabbar").is_visible(), "Mobile tabbar not visible at 390x844"
                    assert not page.locator("#btn-sidebar-toggle").is_visible(), "#btn-sidebar-toggle should be hidden on 390x844 mobile"
                    snap(page, "mobile-decks.png")
                    # Open mobile drawer, assert zero overflow, and verify #btn-sidebar-collapse closes it
                    page.locator("#btn-mobile-menu").click()
                    page.locator("#app.mobile-drawer-open").wait_for(state="visible")
                    page.wait_for_timeout(220)
                    assert_zero_overflow(page, "decks+mobile-drawer", f"{vp_name}({w}x{h})")
                    page.locator("#btn-sidebar-collapse").click()
                    page.wait_for_function(
                        "() => !document.getElementById('app').classList.contains('mobile-drawer-open')"
                    )
                elif vp_name == "mobile" and route == "review":
                    snap(page, "mobile-review.png")

        results["responsive_overflow"] = "PASS"

        # Final zero-error audit across entire session
        tracker.assert_clean(engine_name)
        results["zero_runtime_errors"] = "PASS"

    finally:
        context.close()

    latency_summary: dict[str, dict[str, float | int]] = {}
    for meth, samples in sorted(tracker.rpc_core_ms.items()):
        if not samples:
            continue
        latency_summary[meth] = {
            "count": len(samples),
            "min_ms": round(min(samples), 2),
            "median_ms": round(statistics.median(samples), 2),
            "max_ms": round(max(samples), 2),
        }

    return {
        "engine": engine_name,
        "checks": results,
        "notes": notes,
        "screenshots": screenshots_saved,
        "console_errors": len(tracker.console_errors),
        "page_errors": len(tracker.page_errors),
        "bad_responses": len(tracker.bad_responses),
        "rpc_core_latencies": latency_summary,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Recolo Web E2E Playwright Test & Visual QA Runner")
    parser.add_argument("--cloud", action="store_true", help="Run the same suite against the built Sites Worker with ephemeral D1 and R2")
    parser.add_argument(
        "--engines",
        default="chromium,webkit",
        help="Comma-separated Playwright engines to run (default: chromium,webkit)",
    )
    parser.add_argument(
        "--screenshots-dir",
        type=Path,
        default=DEFAULT_SCREENSHOTS,
        help=f"Directory to save QA screenshots (default: {DEFAULT_SCREENSHOTS})",
    )
    parser.add_argument(
        "--core-bin",
        type=Path,
        default=DEFAULT_CORE_BIN,
        help=f"Path to compiled native Recolo binary (default: {DEFAULT_CORE_BIN})",
    )
    parser.add_argument(
        "--keep-vault",
        action="store_true",
        help="Keep temporary vault directories after exit for debugging",
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=None,
        help="Optional path to write full JSON test report",
    )
    args = parser.parse_args()

    args.core_bin = args.core_bin.resolve()
    if not args.cloud and (not args.core_bin.is_file() or not os.access(args.core_bin, os.X_OK)):
        print(f"ERROR: Core binary not found at {args.core_bin}", file=sys.stderr)
        return 2

    engines = [e.strip().lower() for e in args.engines.split(",") if e.strip()]
    if not engines or any(name not in ("chromium", "webkit", "firefox") for name in engines):
        parser.error("--engines must list one or more of chromium, webkit, firefox")
    args.screenshots_dir.mkdir(parents=True, exist_ok=True)

    full_report: dict[str, Any] = {
        "core_bin": None if args.cloud else str(args.core_bin),
        "runtime": "sites" if args.cloud else "native",
        "screenshots_dir": str(args.screenshots_dir),
        "engines": {},
    }
    overall_ok = True

    with sync_playwright() as p:
        for idx, engine_name in enumerate(engines):
            tmp_root = Path(tempfile.mkdtemp(prefix=f"recolo-web-e2e-{engine_name}-"))
            vault_dir = tmp_root / "vault"
            vault_dir.mkdir(parents=True, exist_ok=True)
            port = find_free_port()
            server = GatewayServer(port=port, vault_dir=vault_dir, core_bin=args.core_bin, cloud=args.cloud)
            browser = None
            try:
                print(f"\n=== [{engine_name.upper()}] Starting gateway on 127.0.0.1:{port} (vault: {vault_dir}) ===", flush=True)
                health = server.start()
                print(f"  Gateway healthy: version={health.get('version')} core_pid={health.get('core', {}).get('pid')}", flush=True)

                browser_type = getattr(p, engine_name)
                browser = browser_type.launch(headless=True)
                if args.cloud:
                    verify_cloud_start(browser, server.base_url)
                if idx == 0:
                    verify_http_endpoints(server.base_url, full_report)
                    print("  HTTP endpoints & security checks: PASS", flush=True)
                capture = idx == 0  # Capture high-res screenshots on primary Chromium run
                eng_report = run_engine_suite(
                    engine_name,
                    browser,
                    server.base_url,
                    capture_screenshots=capture,
                    screenshots_dir=args.screenshots_dir,
                )
                eng_report["checks"].update(verify_concurrent_edits(browser, server.base_url))
                eng_report["checks"].update(verify_card_management(browser, server.base_url))
                eng_report["checks"].update(verify_sound_filenames(browser, server.base_url))
                eng_report["checks"].update(verify_layout_reachability(browser, server.base_url))
                if args.cloud:
                    eng_report["checks"]["private_vault_first_visit"] = "PASS"
                    eng_report["checks"].update(verify_cloud_review_updates(browser, server.base_url))
                full_report["engines"][engine_name] = eng_report
                failed_checks = {k: v for k, v in eng_report["checks"].items() if not str(v).startswith("PASS")}
                if failed_checks:
                    overall_ok = False
                    print(f"  [{engine_name.upper()}] COMPLETED WITH FAILURES:", json.dumps(eng_report["checks"], ensure_ascii=False), flush=True)
                else:
                    print(f"  [{engine_name.upper()}] ALL CHECKS PASSED:", json.dumps(eng_report["checks"], ensure_ascii=False), flush=True)
                if eng_report["notes"]:
                    for n in eng_report["notes"]:
                        print(f"    NOTE: {n}", flush=True)
            except Exception as exc:
                overall_ok = False
                tb = traceback.format_exc()
                full_report["engines"][engine_name] = {
                    "error": repr(exc),
                    "traceback": tb,
                    "server_logs_tail": server.read_logs()[-2000:],
                }
                print(f"  [{engine_name.upper()}] FAILED: {exc}\n{tb}", file=sys.stderr, flush=True)
                logs = server.read_logs()
                if logs:
                    print(f"--- gateway logs ({engine_name}) ---\n{logs[-2000:]}\n---", file=sys.stderr, flush=True)
            finally:
                if browser:
                    try:
                        browser.close()
                    except Exception:
                        pass
                server.stop()
                if not args.keep_vault:
                    shutil.rmtree(tmp_root, ignore_errors=True)

    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(full_report, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n=== SUMMARY JSON ===")
    print(json.dumps(full_report, indent=2, ensure_ascii=False))
    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
