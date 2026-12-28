#!/usr/bin/env bash
# Download only the upstream macOS distribution. Verify before extraction.
set -euo pipefail
if [[ $# != 1 || ! -d "$1" || -e "$1/Sparkle.framework" ]]; then
  echo "Usage: scripts/fetch-sparkle.sh FRESH_DIRECTORY" >&2
  exit 2
fi
version=2.11.1
expected=d1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98
dir=$(cd "$1" && pwd)
archive="$dir/Sparkle.tar.xz"
if [[ -n ${RECOLO_SPARKLE_ARCHIVE:-} ]]; then
  cp "$RECOLO_SPARKLE_ARCHIVE" "$archive"
else
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 --max-time 180 \
    "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$archive"
fi
(cd "$dir" && printf '%s  Sparkle.tar.xz\n' "$expected" | shasum -a 256 -c -)
tar -xf "$archive" -C "$dir"
test -x "$dir/Sparkle.framework/Versions/B/Sparkle"
test -x "$dir/Sparkle.framework/Versions/B/Autoupdate"
test -x "$dir/Sparkle.framework/Versions/B/Updater.app/Contents/MacOS/Updater"
test -x "$dir/bin/sign_update"
test -s "$dir/LICENSE"
echo "Verified Sparkle $version"
