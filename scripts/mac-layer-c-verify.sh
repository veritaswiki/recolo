#!/usr/bin/env bash
# Recolo macOS 15+ Apple Silicon Layer C Verification Harness (RFC v2 §6.3)
#
# Runs automated Layer C checks (Items 1-3) on real macOS ARM64 hardware and
# generates a structured sign-off report with checkboxes for interactive GUI
# checks (Items 4-7). Supports `--dry-run` on Linux/macOS without fabricating
# macOS results.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

DRY_RUN=0
PHYSICAL=0
SKIP_SIGKILL=0
OUT_DIR=""

usage() {
  cat <<'EOF'
Usage: scripts/mac-layer-c-verify.sh [options]

Options:
  --physical-mac   Confirmed physical Mac and storage. Required for actual runs.
  --dry-run        Print the verification plan and run non-destructive host/repo
                   sanity checks without executing macOS Layer C hardware tests.
                   Safe on Linux (reports Layer C as NOT RUN).
  --out-dir DIR    New or empty directory for logs and layer-c-report.md
                   (default: ./build/layer-c-verify-<timestamp>).
  --skip-sigkill   Skip the APFS SIGKILL crash drill (Item 3).
  -h, --help       Show this help message.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --physical-mac)
      PHYSICAL=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-sigkill)
      SKIP_SIGKILL=1
      shift
      ;;
    --out-dir)
      if [ "$#" -lt 2 ]; then
        echo "error: --out-dir requires a directory argument" >&2
        exit 2
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

HOST_OS="$(uname -s)"
HOST_ARCH="$(uname -m)"
GIT_SHA="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
GIT_BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
BLOOD_VER="$(blood --version 2>/dev/null || echo 'not-installed')"

# Check only manifests. Treat unreadable or missing files as failures too.
check_manifests() {
  local status
  if grep -nE '"(pkg/)?objc"|^[[:space:]]*toolchain[[:space:]]*:' \
      "$REPO_ROOT/workspace.blood" "$REPO_ROOT"/pkg/*/package.blood "$REPO_ROOT"/apps/*/package.blood; then
    echo "FAIL: forbidden pkg/objc dependency or pinned toolchain"
    return 1
  else
    status=$?
    [ "$status" -eq 1 ] || return "$status"
  fi
}

if [ "$DRY_RUN" -eq 1 ]; then
  echo "=== Recolo Layer C Verification (DRY RUN) ==="
  echo "Repo root   : $REPO_ROOT"
  echo "Git ref     : $GIT_BRANCH @ $GIT_SHA"
  echo "Host OS/Arch: $HOST_OS / $HOST_ARCH"
  echo "Blood       : $BLOOD_VER"
  echo ""
  echo "Sanity checks (non-destructive):"
  if [ -f "$REPO_ROOT/workspace.blood" ]; then
    echo "  [OK] workspace.blood present"
  else
    echo "  [FAIL] workspace.blood missing" >&2
    exit 1
  fi
  if [ -f "$REPO_ROOT/pkg/platform_mac/mac/surface_mac.m" ] && [ -f "$REPO_ROOT/pkg/platform_mac/mac/audio_mac.m" ]; then
    echo "  [OK] macOS Obj-C ARC shims present (surface_mac.m, audio_mac.m)"
  else
    echo "  [FAIL] macOS Obj-C shims missing" >&2
    exit 1
  fi
  check_manifests
  echo "  [OK] No pkg/objc dependency or toolchain pin in manifests"
  [ -f "$REPO_ROOT/scripts/check-crash-recovery.py" ] || { echo "FAIL: recovery harness missing"; exit 1; }
  echo ""
  echo "Planned macOS 15+ Apple Silicon Layer C steps:"
  echo "  [Item 1] Blood + Xcode CLT 16.3+ check/lint/test, --dev and --release, otool -L + double smoke per binary"
  echo "  [Item 2] 128x128 RWKV backend microbenchmark (--bench-rwkv: std.simd.f32x4 vs blas.cblas.Live Accelerate)"
  echo "  [Item 3] Real APFS SIGKILL drills for reviews, backup and restore + integrity_check + manifest, CRC and media verification"
  echo "  [Item 4] Manual GUI (--gui --vault <dir>): WKWebView + UiOverlayMetalView focus, hotkeys, Hybrid, daily limits, time zones, backup and modal checks"
  echo "  [Item 5] Manual GUI: Offline WKContentRuleList sandbox, MIT KaTeX, Dark/Light zero white flash"
  echo "  [Item 6] Manual GUI: CoreText CJK rendering + native macOS CJK IME + live preview sync"
  echo "  [Item 7] Manual GUI: AVFoundation 5-format audio, flip interrupt, corrupt toast, idle CADisplayLink CPU (~0%)"
  echo ""
  if [ "$HOST_OS" = "Linux" ]; then
    echo "Result: Layer C: NOT RUN (Linux Orb)"
  else
    echo "Result: Layer C: NOT RUN (dry-run on $HOST_OS/$HOST_ARCH)"
  fi
  exit 0
fi

# Fail closed when executed without --dry-run outside real Apple Silicon macOS.
if [ "$PHYSICAL" -ne 1 ]; then
  echo "Layer C: NOT RUN (confirm the physical Mac and storage first, then use --physical-mac)" >&2
  exit 2
fi
python3 -B "$SCRIPT_DIR/mac-acceptance.py" probe --expect "$(git -C "$REPO_ROOT" rev-parse HEAD)"
if [ "$HOST_OS" != "Darwin" ] || [ "$HOST_ARCH" != "arm64" ]; then
  echo "error: Layer C verification requires real macOS 15+ Apple Silicon (Darwin/arm64); detected $HOST_OS/$HOST_ARCH." >&2
  echo "       Run with --dry-run on non-macOS hosts, and report Layer C as: NOT RUN ($HOST_OS/$HOST_ARCH)." >&2
  exit 1
fi

MACOS_VER="$(sw_vers -productVersion)"
MACOS_MAJOR="${MACOS_VER%%.*}"
if [ "${MACOS_MAJOR:-0}" -lt 15 ]; then
  echo "error: Layer C requires macOS 15+; detected macOS $MACOS_VER." >&2
  exit 1
fi

if ! command -v blood >/dev/null 2>&1; then
  echo "error: blood is not on PATH. Run these commands from the repository root." >&2
  echo "       scripts/install-locked-blood.sh" >&2
  echo '       export PATH="$PWD/build/blood/bin:$PATH"' >&2
  exit 1
fi

if ! command -v clang >/dev/null 2>&1; then
  echo "error: clang (Xcode CLT 16.3+) is not installed. Run: xcode-select --install" >&2
  exit 1
fi

TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="${OUT_DIR:-$REPO_ROOT/build/layer-c-verify-$TS}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd -P)"
if [ "$(stat -f '%d' "$REPO_ROOT")" != "$(stat -f '%d' "$OUT_DIR")" ]; then
  echo "Layer C: NOT RUN (output must be on the verified checkout volume)" >&2
  exit 2
fi
CONTENTS="$(ls -A "$OUT_DIR")"
if [ -n "$CONTENTS" ]; then
  echo "error: use a new or empty --out-dir to avoid reusing old evidence." >&2
  exit 1
fi
cd "$REPO_ROOT"

CHIP_NAME="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo 'Apple Silicon')"
CLANG_VER="$(clang --version | sed -n '1p')"
XCODE_DEV_DIR="$(xcode-select -p 2>/dev/null || echo 'unknown')"

ITEM1_STATUS="FAIL"
ITEM1_NOTE=""
ITEM2_STATUS="NOT RUN"
ITEM2_NOTE=""
ITEM3_STATUS="NOT RUN"
ITEM3_NOTE=""

echo "=== Recolo Layer C Verification on macOS $MACOS_VER ($CHIP_NAME) ==="
echo "Output directory: $OUT_DIR"

# Functions run in an if condition. Bash disables errexit throughout such
# functions, so propagate every command failure explicitly (including pipes).
check_developer_tools() {
  local version
  case "$XCODE_DEV_DIR" in
    */CommandLineTools)
      version="$(pkgutil --pkg-info=com.apple.pkg.CLTools_Executables | awk '/^version:/ {print $2}')" || return 1
      ;;
    *)
      version="$(xcodebuild -version | awk '/^Xcode / {print $2}')" || return 1
      ;;
  esac
  echo "Xcode or CLT version: $version"
  awk -F. 'NR == 1 && ($1+0 > 16 || ($1+0 == 16 && $2+0 >= 3)) {ok=1} END {exit !ok}' <<<"$version"
}

run_tests() {
  local log="$OUT_DIR/$1.log"
  shift
  BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --no-color --show-output "$@" 2>&1 | tee "$log" || return 1
  # A filter matching no tests may still have a successful process exit.
  awk '
    END {
      if ($1 != "ok") exit 1
      for (i = 2; i <= NF; ++i) {
        split($i, pair, "=")
        totals[pair[1]] = pair[2]
      }
      exit !(totals["executed"] ~ /^[1-9][0-9]*$/ &&
             totals["picked"] == totals["executed"] && totals["executed"] == totals["passed"] &&
             totals["failed"] == "0" && totals["skipped"] == "0" && totals["refused"] == "0")
    }
  ' "$log" || {
    echo "FAIL: expected a nonempty passing test suite ($log)"
    return 1
  }
}

build_one() {
  local mode="$1" suffix="$2" framework
  local binary="$OUT_DIR/recolo-macos$suffix"
  local log="$OUT_DIR/native-build$suffix.log" linkage="$OUT_DIR/linkage$suffix.log"
  blood --frozen build recolo.app.main "$mode" -o "$binary" 2>&1 | tee "$log" || return 1
  if grep -iE '(^|[[:space:]])warning(:|[[:space:]])' "$log"; then
    echo "FAIL: native build emitted warnings"
    return 1
  fi
  otool -L "$binary" | tee "$linkage" || return 1
  for framework in AppKit CoreFoundation CoreGraphics CoreVideo Foundation QuartzCore WebKit AVFoundation Accelerate; do
    grep -Fq "/$framework.framework/" "$linkage" || {
      echo "FAIL: missing framework $framework"
      return 1
    }
  done
  "$binary" --smoke || return 1
  "$binary" --smoke || return 1
}

build_and_smoke() {
  check_manifests || return 1
  check_developer_tools || return 1
  blood --version || return 1
  "$SCRIPT_DIR/fetch-locked.sh" || return 1
  blood --frozen check || return 1
  blood --frozen lint apps/desktop pkg/domain pkg/sched pkg/storage pkg/ui pkg/platform_mac || return 1
  run_tests tests || return 1
  "$SCRIPT_DIR/stage-mac-resources.sh" "$OUT_DIR" || return 1
  build_one --dev "" || return 1
  build_one --release "-release" || return 1
}

run_benchmarks() {
  local workload backend
  "$OUT_DIR/recolo-macos-release" --bench-rwkv | tee "$OUT_DIR/rwkv.log" || return 1
  for workload in single_step pool48; do
    for backend in SimdF32x4 BlasLive; do
      grep -Eq "^$workload +$backend +: P50=[0-9.]+ ms +P95=[0-9.]+ ms" "$OUT_DIR/rwkv.log" || return 1
    done
  done
  run_tests benchmark-tests --release -k benchmark || return 1
  run_tests rwkv-tests --release -k rwkv || return 1
}

run_apfs_drill() {
  local dir="$OUT_DIR/apfs-sigkill-drill" volume info
  mkdir "$dir" || return 1
  volume="$(df -P "$dir" | awk 'NR == 2 {print $1}')" || return 1
  [ -n "$volume" ] || return 1
  info="$(diskutil info "$volume")" || return 1
  echo "$info"
  grep -Eiq '(File System Personality|Type \(Bundle\)):[[:space:]]+APFS([[:space:]]|$)' <<<"$info" || {
    echo "FAIL: $dir is not on a verified APFS volume"
    return 1
  }
  python3 "$SCRIPT_DIR/check-crash-recovery.py" "$OUT_DIR/recolo-macos" "$dir" || return 1
}

echo "[Item 1] Running native macOS build and linkage checks..."
if build_and_smoke >"$OUT_DIR/item1-build.log" 2>&1; then
  ITEM1_STATUS="PASS"
  ITEM1_NOTE="Build, linkage and double smoke passed. See item1-build.log"
else
  ITEM1_NOTE="Command failed. See item1-build.log"
fi
echo "  [$ITEM1_STATUS] Item 1"

if [ "$ITEM1_STATUS" != "PASS" ]; then
  ITEM2_NOTE="Blocked by Item 1"
  ITEM3_NOTE="Blocked by Item 1"
else
  echo "[Item 2] Comparing release RWKV backends..."
  if run_benchmarks >"$OUT_DIR/item2-bench.log" 2>&1; then
    ITEM2_STATUS="PASS"
    ITEM2_NOTE="P50/P95 recorded in item2-bench.log. Record the backend decision below."
  else
    ITEM2_STATUS="FAIL"
    ITEM2_NOTE="Benchmark or parity check failed. See item2-bench.log"
  fi

  if [ "$SKIP_SIGKILL" -eq 1 ]; then
    ITEM3_NOTE="Skipped via --skip-sigkill"
  else
    echo "[Item 3] Interrupting live review commits on APFS..."
    if run_apfs_drill >"$OUT_DIR/item3-apfs-sigkill.log" 2>&1; then
      ITEM3_STATUS="PASS"
      ITEM3_NOTE="Five interrupted vaults checked against replay. Interrupted backup and restore verified. See item3-apfs-sigkill.log"
    else
      ITEM3_STATUS="FAIL"
      ITEM3_NOTE="APFS recovery failed. See item3-apfs-sigkill.log"
    fi
  fi
fi
echo "  [$ITEM2_STATUS] Item 2"
echo "  [$ITEM3_STATUS] Item 3"

# --- Write structured Layer C Sign-Off Report ---
REPORT_FILE="$OUT_DIR/layer-c-report.md"
cat >"$REPORT_FILE" <<EOF
# Recolo Layer C Sign-Off Report (macOS 15+ Apple Silicon)

- **Date (UTC)**: $TS
- **Hardware**: $CHIP_NAME, macOS $MACOS_VER ($HOST_ARCH)
- **Xcode CLT**: $CLANG_VER (\`$XCODE_DEV_DIR\`)
- **Blood Toolchain**: $BLOOD_VER
- **Git Branch / SHA**: \`$GIT_BRANCH\` @ \`$GIT_SHA\`

| # | Layer C Item (RFC v2 §6.3) | Status | Evidence / Notes |
| ---: | --- | --- | --- |
| 1 | Native Blood + Xcode CLT build & link (\`recolo.app.main\`, zero \`pkg/objc\`) | $ITEM1_STATUS | $ITEM1_NOTE |
| 2 | 128×128 backend bench (\`SimdF32x4\` vs \`blas.cblas.Live\` Accelerate) | $ITEM2_STATUS | $ITEM2_NOTE |
| 3 | Real APFS \`SIGKILL\` recovery for reviews, backups and restores | $ITEM3_STATUS | $ITEM3_NOTE |
| 4 | \`WKWebView\` + \`UiOverlayMetalView\` focus, hotkeys & modal click-through | NOT RUN (manual GUI) | Launch \`$OUT_DIR/recolo-macos --gui --vault $OUT_DIR/gui-vault\` and follow \`docs/MAC-LAYER-C-VERIFICATION.md\` §3 Item 4 |
| 5 | Offline sandbox (\`WKContentRuleList\`), MIT KaTeX & Dark/Light zero white flash | NOT RUN (manual GUI) | Follow \`docs/MAC-LAYER-C-VERIFICATION.md\` §3 Item 5 |
| 6 | CoreText CJK rendering & native macOS CJK IME + live preview sync | NOT RUN (manual GUI) | Follow \`docs/MAC-LAYER-C-VERIFICATION.md\` §3 Item 6 |
| 7 | \`AVFoundation\` 5-format audio, flip interrupt, corrupt toast & idle CPU (~0%) | NOT RUN (manual GUI) | Follow \`docs/MAC-LAYER-C-VERIFICATION.md\` §3 Item 7 |

### Backend & Modal Decisions (fill in after Items 2 & 4)
- **Locked RWKV default backend**: \`<SimdF32x4 | Blas>\` (candidate pool cap: \`<N>\`)
- **Modal \`takeSnapshot\` fallback needed?**: \`<No | Yes (reason)>\`
EOF

echo ""
echo "Report generated: $REPORT_FILE"
if [ "$ITEM1_STATUS" != "PASS" ] || [ "$ITEM2_STATUS" != "PASS" ] || [ "$ITEM3_STATUS" = "FAIL" ]; then
  exit 1
fi
