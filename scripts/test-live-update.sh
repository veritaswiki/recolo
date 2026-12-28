#!/usr/bin/env bash
# Never run in a personal session. Relaunching the published app will create
# an empty default vault inside the disposable GitHub-hosted Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $GITHUB_REPOSITORY == veritaswiki/recolo && $GITHUB_EVENT_NAME == workflow_dispatch ]]
[[ $(uname -s) == Darwin && $(uname -m) == arm64 && ! -e "$HOME/.recolo" ]]
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
tmp=$(mktemp -d "$RUNNER_TEMP/live-update.XXXXXXXX")
host="$tmp/Recolo.app"
name="Recolo-$VERSION-arm64.dmg"
releases=https://github.com/veritaswiki/recolo/releases
fetch() {
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 90 -o "$2" "$1"
}
fetch "$releases/latest/download/appcast.xml" "$tmp/appcast.xml"
fetch "$releases/download/v$VERSION/$name" "$tmp/$name"
fetch "$releases/download/v$VERSION/$name.sha256" "$tmp/$name.sha256"
python3 -B scripts/update_feed.py verify "$VERSION" "$tmp/$name"
hdiutil verify "$tmp/$name"
mount="$tmp/readonly"
mkdir "$mount"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$tmp/$name"
trap 'hdiutil detach "$mount"' EXIT
codesign --verify --deep --strict "$mount/Recolo.app"
shasum -a 256 "$mount/Recolo.app/Contents/MacOS/recolo" | cut -d' ' -f1 > "$tmp/expected"
cp "$mount/Recolo.app/Contents/Info.plist" "$tmp/released.plist"
mkdir -p "$host/Contents/MacOS" "$host/Contents/Frameworks" "$host/Contents/Resources"
ditto "$mount/Recolo.app/Contents/Frameworks/Sparkle.framework" "$host/Contents/Frameworks/Sparkle.framework"
cp "$mount/Recolo.app/Contents/Resources/Recolo.icns" "$host/Contents/Resources/"
hdiutil detach "$mount"
trap - EXIT

# 0.0.1 is a test-only predecessor. No historical Recolo had an updater.
python3 -B - "$tmp/released.plist" "$host/Contents/Info.plist" "$VERSION" <<'PY'
import pathlib, plistlib, sys
info = plistlib.loads(pathlib.Path(sys.argv[1]).read_bytes())
if info["CFBundleVersion"] != sys.argv[3] or info["CFBundleIdentifier"] != "org.veritaswiki.recolo":
    raise SystemExit("unexpected release")
info.update(CFBundleVersion="0.0.1", CFBundleShortVersionString="0.0.1", SUEnableAutomaticChecks=False)
pathlib.Path(sys.argv[2]).write_bytes(plistlib.dumps(info))
PY
xcrun clang -std=c23 -fobjc-arc -Wall -Wextra -Werror -mmacosx-version-min=15.0 \
  tests/mac/live_update_host.m pkg/platform_mac/mac/updater_mac.m -framework AppKit -framework Foundation \
  -o "$tmp/test-driver"
cp "$tmp/test-driver" "$host/Contents/MacOS/recolo"
codesign --force --sign - "$host"
codesign --verify --deep --strict "$host"
"$host/Contents/MacOS/recolo" >"$tmp/clicks.log" 2>&1 || {
  tail -40 "$tmp/clicks.log"
  exit 1
}
grep '^STEP ' "$tmp/clicks.log"
grep -q '^STEP 3 ' "$tmp/clicks.log"
# The installer and Launch Services run out of process. Confirm replacement,
# relaunch at the exact path and a responding signed binary, in that order.
for _ in {1..75}; do
  if [[ -x "$host/Contents/MacOS/recolo" ]] &&
      [[ $(shasum -a 256 "$host/Contents/MacOS/recolo" | cut -d' ' -f1) == "$(cat "$tmp/expected")" ]] &&
      "$tmp/test-driver" running "$host"; then
    cmp "$tmp/released.plist" "$host/Contents/Info.plist"
    codesign --verify --deep --strict "$host"
    "$host/Contents/MacOS/recolo" --smoke
    sleep 3
    "$tmp/test-driver" running "$host"
    echo "PASS simulated predecessor -> GitHub v$VERSION via standard Sparkle UI, exact binary and relaunch"
    exit 0
  fi
  sleep 1
done
echo 'Could not verify replacement and relaunch' >&2
plutil -extract CFBundleVersion raw "$host/Contents/Info.plist" || true
exit 1
