#!/usr/bin/env bash
# Check the image the user actually downloads. The disposable test app has its
# own identifier and automatic checks disabled. Never start the real GUI.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 2 || $(uname -s) != Darwin || $(uname -m) != arm64 ]]; then
  echo 'Usage (macOS arm64): scripts/verify-macos-release.sh VERSION RELEASE_DIRECTORY' >&2
  exit 2
fi
version=$1
dir=$(cd "$2" && pwd)
name="Recolo-$version-arm64.dmg"
(cd "$dir" && shasum -a 256 -c "$name.sha256")
hdiutil verify "$dir/$name"
temp=$(mktemp -d "${TMPDIR:-/tmp}/recolo-image-test.XXXXXXXX")
mount="$temp/image"
mkdir "$mount"
attached=0
cleanup() {
  if [[ $attached == 1 ]]; then
    hdiutil detach "$mount" || return 1
  fi
  rm -rf "$temp"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dir/$name"
attached=1
app="$mount/Recolo.app"
info="$app/Contents/Info.plist"
framework="$app/Contents/Frameworks/Sparkle.framework"
binary="$app/Contents/MacOS/recolo"
test "$(readlink "$mount/Applications")" = /Applications
test -s "$app/Contents/Resources/Sparkle-LICENSE.txt"
grep -Fq 'Copyright (c) 2023, Open Spaced Repetition' "$app/Contents/Resources/THIRD-PARTY-NOTICES.md"
test -s "$app/Contents/Resources/katex/fonts/LICENSE"
test -s "$app/Contents/Resources/licenses/blood/THIRD-PARTY-NOTICES.md"
test -s "$app/Contents/Resources/katex/katex.min.js"
test -x "$framework/Versions/B/Autoupdate"
test "$(lipo -archs "$binary")" = arm64
codesign --verify --deep --strict --verbose=2 "$app"
if [[ ${RECOLO_EXPECT_NOTARIZED:-0} == 1 ]]; then
  xcrun stapler validate "$dir/$name"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dir/$name"
  spctl --assess --type execute --verbose=2 "$app"
fi
"$binary" --smoke
"$binary" --smoke
python3 -B scripts/check-study-clock.py "$binary"

host="$temp/RecoloUpdaterTest.app"
mkdir -p "$host/Contents/MacOS" "$host/Contents/Frameworks"
ditto "$framework" "$host/Contents/Frameworks/Sparkle.framework"
python3 -B - "$info" "$host/Contents/Info.plist" "${version%%-*}" <<'PY'
import pathlib, plistlib, sys, uuid

installed = plistlib.loads(pathlib.Path(sys.argv[1]).read_bytes())
template = pathlib.Path("packaging/macos/Info.plist.in").read_text()
expected = plistlib.loads(template.replace("@VERSION@", sys.argv[3]).replace("@SHORT_VERSION@", sys.argv[3]).encode())
if installed != expected:
    raise SystemExit("Unexpected version or update configuration on the mounted disk image")
installed.update(CFBundleIdentifier="org.veritaswiki.recolo.UpdaterTest." + uuid.uuid4().hex,
                 CFBundleExecutable="updater-test", SUEnableAutomaticChecks=False, LSUIElement=True)
pathlib.Path(sys.argv[2]).write_bytes(plistlib.dumps(installed))
PY
xcrun clang -std=c23 -fobjc-arc -Wall -Wextra -Werror -mmacosx-version-min=15.0 \
  tests/mac/updater_host.m pkg/platform_mac/mac/updater_mac.m \
  -framework AppKit -framework Foundation -o "$host/Contents/MacOS/updater-test"
codesign --force --sign - "$host"
"$host/Contents/MacOS/updater-test" "${version%%-*}"
hdiutil detach "$mount"
attached=0
echo "PASS read-only image, arm64 bundle, signatures, release settings, smoke and updater host"
