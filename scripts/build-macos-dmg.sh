#!/usr/bin/env bash
# Build Recolo.app and package Recolo-<version>-arm64.dmg on macOS 15+ Apple Silicon.
# Supports --dry-run on Linux/macOS without fabricating macOS build artifacts.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

VERSION=""
OUT_DIR=""
DRY_RUN=0
SKIP_BUILD=0

usage() {
  cat <<'EOF'
Usage: scripts/build-macos-dmg.sh [options]

Options:
  --version VER    Release version string (default: git describe or 0.1.0-dev).
  --out-dir DIR    Output directory for Recolo.app and Recolo-<ver>-arm64.dmg
                   (default: ./build/release).
  --skip-build     Reuse an existing binary at <out-dir>/Recolo.app/Contents/MacOS/recolo.
  --dry-run        Validate inputs and print the packaging plan without building.
                   Safe on Linux.
  -h, --help       Show this help message.

Environment variables (optional signing & notarization):
  APPLE_DEVELOPER_ID     Developer ID Application identity for hardened runtime signing.
                         When unset, signs Recolo ad hoc and preserves Sparkle signatures.
  APPLE_NOTARY_PROFILE   Keychain profile for `xcrun notarytool submit --keychain-profile`.
  APPLE_ID               Apple ID email (used with APPLE_TEAM_ID & APPLE_APP_PASSWORD).
  APPLE_TEAM_ID          Apple Developer Team ID.
  APPLE_APP_PASSWORD     App-specific password for notarytool.
  RECOLO_SPARKLE_ARCHIVE Optional offline copy of the pinned Sparkle distribution.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      if [ "$#" -lt 2 ]; then
        echo "error: --version requires a value" >&2
        exit 2
      fi
      VERSION="$2"
      shift 2
      ;;
    --out-dir)
      if [ "$#" -lt 2 ]; then
        echo "error: --out-dir requires a directory argument" >&2
        exit 2
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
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

if [ -z "$VERSION" ]; then
  RAW_VER="$(git -C "$REPO_ROOT" describe --tags --always 2>/dev/null || echo "0.1.0-dev")"
  VERSION="${RAW_VER#v}"
fi
if [[ ! "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z.+-]*$ ]]; then
  echo "error: invalid version" >&2
  exit 2
fi
# Sanitize CFBundleShortVersionString / CFBundleVersion to valid numeric macOS bundle version (MAJOR.MINOR.PATCH).
BASE_VER="${VERSION%%-*}"
if [[ "$BASE_VER" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
  SHORT_VERSION="$BASE_VER"
  BUNDLE_VERSION="$BASE_VER"
else
  SHORT_VERSION="0.0.0"
  BUNDLE_VERSION="0.0.0"
fi
OUT_DIR="${OUT_DIR:-$REPO_ROOT/build/release}"
# The compiler runs from REPO_ROOT. Resolve caller-relative paths just once.
if [[ "$OUT_DIR" != /* ]]; then
  OUT_DIR="$PWD/$OUT_DIR"
fi

HOST_OS="$(uname -s)"
HOST_ARCH="$(uname -m)"

PLIST_TEMPLATE="$REPO_ROOT/packaging/macos/Info.plist.in"
KATEX_SRC="$REPO_ROOT/assets/katex"
ICON_SRC="$REPO_ROOT/assets/icons/Recolo.icns"

APP_DIR="$OUT_DIR/Recolo.app"
APP_BINARY="$APP_DIR/Contents/MacOS/recolo"
DMG_NAME="Recolo-${VERSION}-arm64.dmg"
DMG_PATH="$OUT_DIR/$DMG_NAME"
SHA_PATH="$DMG_PATH.sha256"

if [ ! -f "$PLIST_TEMPLATE" ]; then
  echo "error: missing Info.plist template: $PLIST_TEMPLATE" >&2
  exit 1
fi

python3 "$REPO_ROOT/scripts/mac-icon.py"
for asset in katex.min.js katex.min.css fonts/KaTeX_Main-Regular.woff2 LICENSE; do
  if [ ! -s "$KATEX_SRC/$asset" ]; then
    echo "error: missing offline KaTeX asset: $KATEX_SRC/$asset" >&2
    exit 1
  fi
done
if ! compgen -G "$KATEX_SRC/fonts/*.woff2" >/dev/null; then
  echo "error: missing offline KaTeX fonts: $KATEX_SRC/fonts" >&2
  exit 1
fi

# The app must carry the licences of the code compiled into it.
if ! grep -Fq 'Copyright (c) 2023, Open Spaced Repetition' "$REPO_ROOT/THIRD-PARTY-NOTICES.md" ||
  [ ! -s "$REPO_ROOT/licenses/blood/THIRD-PARTY-NOTICES.md" ]; then
  echo "error: missing third-party notices" >&2
  exit 1
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "=== Recolo macOS DMG Packaging (DRY RUN) ==="
  echo "Repo root     : $REPO_ROOT"
  echo "Host OS/Arch  : $HOST_OS / $HOST_ARCH"
  echo "Version       : $VERSION (bundle: $SHORT_VERSION / $BUNDLE_VERSION)"
  echo "Output dir    : $OUT_DIR"
  echo "App bundle    : $APP_DIR"
  echo "DMG artifact  : $DMG_PATH"
  echo "Info.plist.in : $PLIST_TEMPLATE [OK]"
  echo "KaTeX assets  : $KATEX_SRC [OK]"
  echo "Updater       : Sparkle with a signed GitHub Releases feed and signed DMG"
  if [ -n "${APPLE_DEVELOPER_ID:-}" ]; then
    echo "Code signing  : Developer ID configured + hardened runtime"
  else
    echo "Code signing  : ad-hoc (codesign --force --sign -)"
  fi
  if [ -n "${APPLE_DEVELOPER_ID:-}" ] && { [ -n "${APPLE_NOTARY_PROFILE:-}" ] || [ -n "${APPLE_ID:-}" ]; }; then
    echo "Notarization  : enabled (xcrun notarytool + stapler)"
  else
    echo "Notarization  : disabled (no notary credentials configured)"
  fi
  echo "Result: dry-run OK (no macOS build executed on $HOST_OS/$HOST_ARCH)"
  exit 0
fi

# Building a diagnostic image on macOS arm64 is independent of hardware sign-off.
if [ "$HOST_OS" != "Darwin" ] || [ "$HOST_ARCH" != "arm64" ]; then
  echo "error: build-macos-dmg.sh requires macOS Apple Silicon (Darwin/arm64); detected $HOST_OS/$HOST_ARCH." >&2
  echo "       Run with --dry-run on non-macOS hosts." >&2
  exit 1
fi

for cmd in codesign hdiutil nm shasum plutil; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "error: required macOS tool not found: $cmd" >&2
    exit 1
  fi
done

mkdir -p "$OUT_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources" "$APP_DIR/Contents/Frameworks"
TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/recolo-package.XXXXXXXX")"
trap 'rm -rf "$TEMP_ROOT"' EXIT
SDK="$TEMP_ROOT/sdk"
mkdir "$SDK"
"$SCRIPT_DIR/fetch-sparkle.sh" "$SDK"

if [ "$SKIP_BUILD" -eq 0 ]; then
  if ! command -v blood >/dev/null 2>&1; then
    echo "error: blood is not on PATH" >&2
    exit 1
  fi
  # shellcheck disable=SC2206
  OPT_FLAGS=(${RECOLO_OPT_FLAGS:---opt z --lto full})
  echo "[1/5] Building release binary (recolo.app.main, flags: ${OPT_FLAGS[*]})..."
  (
    cd "$REPO_ROOT"
    blood --frozen build --release "${OPT_FLAGS[@]}" recolo.app.main -o "$APP_BINARY"
  )
else
  echo "[1/5] Reusing existing binary at $APP_BINARY..."
  if [ ! -x "$APP_BINARY" ]; then
    echo "error: --skip-build specified but $APP_BINARY is missing or not executable" >&2
    exit 1
  fi
fi

# A standalone platform test uses a weak stub returning NULL. The app needs
# Blood UI's real window resolver, even when full LTO is enabled.
APP_SYMS="$(nm -m "$APP_BINARY")"
if ! awk '$NF == "_blood_mac_nswindow" && !/weak|undefined/ {found=1} END {exit !found}' <<<"$APP_SYMS"; then
  echo "error: missing strong _blood_mac_nswindow definition in $APP_BINARY" >&2
  exit 1
fi

echo "[2/5] Staging Info.plist and Resources..."
sed \
  -e "s|@VERSION@|${BUNDLE_VERSION}|g" \
  -e "s|@SHORT_VERSION@|${SHORT_VERSION}|g" \
  "$PLIST_TEMPLATE" > "$APP_DIR/Contents/Info.plist"

rm -rf "$APP_DIR/Contents/Resources/katex"
cp -R "$KATEX_SRC" "$APP_DIR/Contents/Resources/katex"

cp "$ICON_SRC" "$APP_DIR/Contents/Resources/Recolo.icns"
FRAMEWORK="$APP_DIR/Contents/Frameworks/Sparkle.framework"
rm -rf "$FRAMEWORK"
ditto "$SDK/Sparkle.framework" "$FRAMEWORK"
cp "$SDK/LICENSE" "$APP_DIR/Contents/Resources/Sparkle-LICENSE.txt"
rm -rf "$APP_DIR/Contents/Resources/licenses"
cp "$REPO_ROOT/LICENSE" "$REPO_ROOT/THIRD-PARTY-NOTICES.md" "$APP_DIR/Contents/Resources/"
cp -R "$REPO_ROOT/licenses" "$APP_DIR/Contents/Resources/licenses"
plutil -lint "$APP_DIR/Contents/Info.plist"
cmp "$ICON_SRC" "$APP_DIR/Contents/Resources/Recolo.icns"
diff -qr "$KATEX_SRC" "$APP_DIR/Contents/Resources/katex"

echo "[3/5] Signing Recolo.app..."
if [ -n "${APPLE_DEVELOPER_ID:-}" ]; then
  # Sign nested components first. Retain Sparkle's sandbox entitlements.
  sign=(codesign --force --options runtime --timestamp --sign "$APPLE_DEVELOPER_ID")
  nested="$FRAMEWORK/Versions/B"
  for service in "$nested"/XPCServices/*.xpc; do
    "${sign[@]}" --preserve-metadata=entitlements "$service"
  done
  for component in "$nested/Autoupdate" "$nested/Updater.app" "$FRAMEWORK" "$APP_DIR"; do
    "${sign[@]}" "$component"
  done
else
  # Preserve Sparkle's upstream signatures when no Developer ID is available.
  codesign --force --sign - "$APP_DIR"
fi
codesign --verify --deep --strict "$APP_DIR"
"$APP_BINARY" --smoke

echo "[4/5] Creating $DMG_NAME (ULMO LZMA)..."
STAGING_DIR="$TEMP_ROOT/staging"
mkdir "$STAGING_DIR"
ditto "$APP_DIR" "$STAGING_DIR/Recolo.app"
ln -s /Applications "$STAGING_DIR/Applications"

rm -f "$DMG_PATH" "$SHA_PATH"
hdiutil create \
  -volname "Recolo" \
  -srcfolder "$STAGING_DIR" \
  -ov \
  -format ULMO \
  "$DMG_PATH"

if [ -n "${APPLE_DEVELOPER_ID:-}" ]; then
  codesign --force --timestamp --sign "$APPLE_DEVELOPER_ID" "$DMG_PATH"
  if [ -n "${APPLE_NOTARY_PROFILE:-}" ]; then
    echo "[4b/5] Notarizing DMG via keychain profile..."
    xcrun notarytool submit "$DMG_PATH" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
  elif [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ] && [ -n "${APPLE_APP_PASSWORD:-}" ]; then
    echo "[4b/5] Notarizing DMG via Apple ID..."
    xcrun notarytool submit "$DMG_PATH" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_PASSWORD" \
      --wait
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
  fi
fi

hdiutil verify "$DMG_PATH"
echo "[5/5] Writing SHA-256 checksum..."
(
  cd "$OUT_DIR"
  shasum -a 256 "$DMG_NAME" > "$(basename "$SHA_PATH")"
  shasum -a 256 -c "$(basename "$SHA_PATH")"
)

echo "Done:"
echo "  App : $APP_DIR"
echo "  DMG : $DMG_PATH"
echo "  SHA : $SHA_PATH"
