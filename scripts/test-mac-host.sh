#!/usr/bin/env bash
# Link the production ARC shim to a small observable, vault-free AppKit host.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 1 || ( "$1" != --compile-only && "$1" != --window ) ]]; then
  echo 'Usage: scripts/test-mac-host.sh --compile-only | --window' >&2
  exit 2
fi
if [[ $(uname -s) != Darwin || $(uname -m) != arm64 ]]; then
  echo 'AppKit diagnostic NOT RUN. Requires native macOS arm64.' >&2
  exit 2
fi
out=$(mktemp -d "${TMPDIR:-/tmp}/recolo-card-test.XXXXXXXX")
trap 'rm -rf "$out"' EXIT
scripts/stage-mac-resources.sh "$out"
xcrun clang -std=c23 -fobjc-arc -Wall -Wextra -Werror -mmacosx-version-min=15.0 \
  tests/mac/card_host.m pkg/platform_mac/mac/surface_mac.m -o "$out/card-host" \
  -framework AppKit -framework Foundation -framework QuartzCore -framework WebKit \
  -framework CoreVideo -framework CoreGraphics -framework CoreFoundation
echo 'PASS AppKit host built'
if [[ $1 == --window ]]; then
  unset RECOLO_KATEX_DIR
  mkdir "$out/other directory"
  cd "$out/other directory"
  "$out/card-host"
fi
