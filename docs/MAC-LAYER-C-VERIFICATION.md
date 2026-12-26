# Recolo macOS 15+ Apple Silicon Layer C Verification Kit

> **Target environment**: Real **macOS 15+ Apple Silicon (`arm64`)** hardware with Xcode Command Line Tools 16.3+ and the latest official Blood toolchain.
> **Purpose**: Execute and sign off all 7 mandatory **Layer C** hardware verification items from Recolo Architecture RFC v2 §6.3.
> **Honesty rule**: Never fabricate or extrapolate macOS results from Linux. Any item not executed on real Apple Silicon macOS hardware MUST be recorded as `NOT RUN`.

---

## 1. Prerequisites & Environment Check

Before running verification, confirm the test Mac meets all requirements:

```bash
sw_vers
uname -m                                  # Must be: arm64
sysctl -n machdep.cpu.brand_string        # Apple M1/M2/M3/M4...
xcode-select -p
clang --version                           # Xcode CLT 16.3+
blood --version                           # Latest official Blood (run `blood update` if needed)
git rev-parse --short HEAD
```

If Blood is not yet installed on the Mac:

```bash
curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/dev/tools/install/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"
blood --version
```

---

## 2. One-Command Automated Runner (Items 1–3 + Report Skeleton)

Run the turnkey verification script from the repository root:

```bash
./scripts/mac-layer-c-verify.sh
```

Useful flags:
- `--dry-run`: Print the execution plan and validate environment/script syntax without executing hardware tests (safe on Linux or macOS; reports `NOT RUN`).
- `--out-dir <path>`: Write raw command logs and the generated `layer-c-report.md` to a custom directory (default: `./build/layer-c-verify-<timestamp>`).
- `--skip-sigkill`: Skip the automated APFS `SIGKILL` stress drill during quick build iteration.

The script automatically executes Items 1–3 (toolchain/native build/linkage, RWKV backend microbenchmark hook, and APFS `SIGKILL` crash drill), captures raw stdout/stderr logs, and writes a pre-filled Markdown sign-off report to `<out-dir>/layer-c-report.md` with structured checkboxes for GUI Items 4–7.

---

## 3. Detailed 7-Item Layer C Sign-Off Checklist (RFC v2 §6.3)

### Item 1 — Latest Blood + Xcode CLT 16.3+ Native Build & Link (`recolo.app.main`)
- **Automated by**: `./scripts/mac-layer-c-verify.sh`
- **What is verified**:
  1. `workspace.blood` has no outdated `toolchain` pin; `blood --version` reports the latest official release.
  2. Zero `pkg/objc` dependency across `workspace.blood` and all `package.blood` manifests.
  3. `blood pkg fetch`, `blood check`, `blood lint apps/desktop pkg/domain pkg/sched pkg/storage pkg/ui pkg/platform_mac` (`0 lint findings`), and `BLOOD_NO_VERDICT_CACHE=1 blood test --show-output` all exit `0`.
  4. `blood build recolo.app.main -o <out>/recolo-macos` compiles `pkg/platform_mac/mac/surface_mac.m` and `pkg/platform_mac/mac/audio_mac.m` with `-std=c23 -fobjc-arc -Wall -Wextra` and zero compiler/linker warnings.
  5. `otool -L <out>/recolo-macos` confirms linkage against macOS frameworks (`AppKit`, `CoreFoundation`, `CoreGraphics`, `CoreVideo`, `Foundation`, `QuartzCore`, `WebKit`, `AVFoundation`, and `Accelerate` when BLAS CBLAS is linked).
  6. Running `<out>/recolo-macos` twice consecutively (idempotent headless end-to-end vault smoke check, also selectable via `--smoke`) exits `0` with zero `/tmp/recolo-smoke-*` residue.
- **Pass criteria**: All 6 sub-checks exit `0` with zero warnings and zero `pkg/objc` references.

### Item 2 — 128×128 Operator Backend Hardware Microbenchmark (`std.simd.f32x4` vs `blas.cblas.Live` Accelerate)
- **Automated hook**: `./scripts/mac-layer-c-verify.sh` builds a release binary (`blood build --release recolo.app.main -o <out>/recolo-macos-release`) and executes `<out>/recolo-macos-release --bench-rwkv` (invoking `recolo.sched.benchmark_rwkv_single_step` and `recolo.sched.benchmark_rwkv_pool` from `pkg/sched/benchmarks.blood` under `blas.cblas.Live`), plus `blood test --release -k benchmark --show-output` and `blood test --release -k rwkv --show-output`.
- **What must be measured on Apple Silicon**:
  - Compare pure-Blood **`std.simd.f32x4`** microkernel (`RwkvBackend.SimdF32x4`) vs **`blas.cblas.Live`** (Apple Accelerate `cblas_sgemv`, `RwkvBackend.Blas`) on the exact same synthetic 504-tensor model in release/opt mode (`<out>/recolo-macos-release --bench-rwkv` / `blood test --release -k benchmark`):
    1. Single committed step (`skip = false`): P50 and P95 latency (ms).
    2. 48-card `InstantQuery` candidate pool (`skip = true` × 48): P50 and P95 latency (ms).
- **Backend decision template** (fill in during Wave 3A/4 sign-off):

| Metric | `std.simd.f32x4` (P50 / P95) | `blas.cblas.Live` Accelerate (P50 / P95) | Winner |
| --- | --- | --- | --- |
| Single step (`skip=false`) | `___ ms / ___ ms` | `___ ms / ___ ms` | `___` |
| 48-card pool (`skip=true`) | `___ ms / ___ ms` | `___ ms / ___ ms` | `___` |
| **Locked default backend** | `SimdF32x4` or `Blas` (note: `Blas` is non-`shareable` across `par_map`) | **Candidate pool cap**: `___` cards | |

### Item 3 — Real APFS `SIGKILL` Crash & Recovery Drill
- **Automated by**: `./scripts/mac-layer-c-verify.sh` (unless `--skip-sigkill` is passed)
- **What is verified on a real APFS volume** (not `MemFs` and not a RAM disk):
  1. Confirm the test directory resides on APFS (`diskutil info .` or `df -T .` shows `apfs`).
  2. Spawn a live workload performing review commits, `tail_undo_ring.bin` writes, and checkpoint switches, and inject `kill -9` (`SIGKILL`) mid-flight across multiple iterations (e.g. 5–10 kills).
  3. On restart / post-kill inspection:
     - `sqlite3 <vault>/recolo.sqlite3 "PRAGMA integrity_check;"` returns `ok`.
     - `manifest.bin` prefix SHA-256 self-heals (Case A exact match, Case B strict-prefix tail catch-up, or Case C checkpoint replay) with zero data loss of committed `review_events`.
     - Every live slot in `cards.shard`, `notes.shard`, `decks.shard`, `presets.shard`, `user.state` passes 64-byte `SlotHeader` CRC32C and `payload_crc32c` validation with zero corruption.
- **Pass criteria**: Zero SQLite corruption (`integrity_check == ok`), zero unrecoverable `StateStore` corruption, and deterministic recovery after every `SIGKILL`.

### Item 4 — `WKWebView` + `UiOverlayMetalView` Focus, Hotkeys & Modal Click-Through
- **Manual interactive check** (launch `<out>/recolo-macos --gui --vault <dir>`, or `--gui` for default `$HOME/.recolo/vault`):
  1. Enter `ReviewSession` with a rendered card in `WKWebView`.
  2. Click blank areas of the card surface, then press `Space` (reveal), `1`/`2`/`3`/`4` (rate), `R` (replay audio), `Cmd+Z` (undo), and `Cmd+K` (command palette). Verify **100% hotkey hit rate** with zero swallowed keys.
  3. Drag-select text inside the card, copy with `Cmd+C`, then press `Space` or `1-4`. Verify focus returns cleanly to `metal_view` and review hotkeys still fire.
  4. Open a blocking modal (`Cmd+K` command palette or GGUF import dialog):
     - Confirm the modal renders cleanly above `WKWebView` (Z-order via `UiOverlayMetalView`).
     - Click and scroll directly over the region covering `WKWebView`: confirm **zero click-through** and **zero scroll bleed** into the underlying card.
- **Fallback trigger criteria**: If on any macOS 15+ version cursor click-through, scroll bleed, or Metal/WebKit compositing jitter occurs under blocking modals, mark Item 4 `FAIL (Fallback Required)` and switch modal handling to `[WKWebView takeSnapshotWithConfiguration:]` + `blood_mac_set_external_texture` while hiding `WKWebView`.

### Item 5 — Offline Security Sandbox, MIT KaTeX & Dark/Light Theme Zero White Flash
- **Manual interactive check**:
  1. Load a test card containing:
     - External image `<img src="https://example.com/pixel.png">` and external script/stylesheet links;
     - Raw HTML `<script>window.__xss=1</script>`;
     - Complex MIT KaTeX inline (`$E=mc^2$`) and display (`$$\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}$$`) formulas;
     - Cloze deletions (`{{c1::answer::hint}}`).
  2. Confirm **zero outbound network requests** (verified via Web Inspector / `lsof -i` / firewall or offline Wi-Fi toggle): `WKContentRuleList` + `WKNavigationDelegate` block all `http://`, `https://`, and `file://` loads, while `recolo-asset://` serves local KaTeX and `<vault>/media/` assets.
  3. Confirm raw HTML is escaped (no script execution), KaTeX formulas and Cloze render cleanly.
  4. Rapidly flip 10+ cards in Dark Mode and toggle macOS Dark ↔ Light appearance: confirm **zero white flash** on card transitions and theme switches (record short screen capture if visual verification is needed).

### Item 6 — CoreText Chinese Rendering & Native macOS CJK IME
- **Manual interactive check**:
  1. Open `CardEditor` (left pane `v.editor`, right pane live `CardSurface` preview).
  2. Switch to macOS native Pinyin or Shuangpin IME and type multi-character Chinese + mixed English/Markdown/LaTeX text (e.g. `测试 RWKV 遗忘曲线 {{c1::记忆稳定性}} $R(t)$`).
  3. Verify:
     - Chinese glyphs render crisply via CoreText with proper fallback and line metrics;
     - The macOS IME candidate popup tracks the caret position accurately (no top-left/origin drift);
     - Pre-edit (marked text) underline renders and commits cleanly;
     - Right-pane live preview stays in sync without dropped keystrokes or frame stutter.

### Item 7 — `AVFoundation` Multi-Format Audio & Idle `CADisplayLink` Power
- **Manual interactive check**:
  1. Play local vault media files in all 5 formats: **MP3**, **M4A (AAC)**, **WAV**, **FLAC**, and **Opus** at `1.0x` and `1.5x` playback rates.
  2. Rapidly flip cards / rate / press `Cmd+Z` mid-playback: verify previous audio stops immediately with **zero overlap / cross-card bleed**.
  3. Trigger playback on a deliberately truncated/corrupt audio file and on a path-traversal attempt (`../secret.mp3`): verify graceful non-blocking error toast and zero crash.
  4. Leave the app window open and idle (no input, no audio, no background rebuild) for 60 seconds and inspect Activity Monitor (or `top -pid <pid> -l 5 -s 2`): verify **`CADisplayLink` zero wakeup** with idle CPU near `0%` (`< 0.5%`).

---

## 4. Structured Layer C Sign-Off Report Template

Copy this template (or use the auto-generated `<out-dir>/layer-c-report.md`) when reporting back to the coordinating thread:

```markdown
# Recolo Layer C Sign-Off Report (macOS 15+ Apple Silicon)

- **Date**: YYYY-MM-DD
- **Tester / Agent**: <name, e.g. Grok>
- **Hardware**: <Apple M-series chip>, macOS <version> (`arm64`)
- **Xcode CLT**: <clang --version>
- **Blood Toolchain**: <blood --version>
- **Git Branch / SHA**: <branch> @ <short-sha>

| # | Layer C Item (RFC v2 §6.3) | Status (`PASS` / `FAIL` / `NOT RUN`) | Key Measurements / Evidence Path |
| ---: | --- | --- | --- |
| 1 | Native Blood + Xcode CLT build & link (`recolo.app.main`, zero `pkg/objc`) | | |
| 2 | 128×128 backend bench (`SimdF32x4` vs `blas.cblas.Live` Accelerate) | | |
| 3 | Real APFS `SIGKILL` crash & recovery (`integrity_check` + `manifest.bin` + CRC) | | |
| 4 | `WKWebView` + `UiOverlayMetalView` focus, hotkeys & modal click-through | | |
| 5 | Offline sandbox (`WKContentRuleList`), MIT KaTeX & Dark/Light zero white flash | | |
| 6 | CoreText CJK rendering & native macOS CJK IME + live preview sync | | |
| 7 | `AVFoundation` 5-format audio, flip interrupt, corrupt toast & idle CPU (~0%) | | |

### Decision & Follow-ups
- **Locked RWKV default backend**: `<SimdF32x4 | Blas>` (pool cap: `<N>`)
- **Modal `takeSnapshot` fallback needed?**: `<No | Yes (reason)>`
- **Blocking issues / defects**: `<None or list>`
```
