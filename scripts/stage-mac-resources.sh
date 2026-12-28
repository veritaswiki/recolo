#!/usr/bin/env bash
# Use next to a loose test binary in a fresh output folder, never in a vault.
set -euo pipefail
if [[ $# != 1 || ! -d "$1" ]]; then
  echo 'Usage: scripts/stage-mac-resources.sh EXISTING_OUTPUT_DIRECTORY' >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd)
src="$root/assets/katex"
out=$(cd "$1" && pwd)/Recolo.resources
for name in katex.min.css katex.min.js fonts/KaTeX_Main-Regular.woff2 LICENSE; do
  [[ -f "$src/$name" && -s "$src/$name" ]] || { echo "Missing KaTeX asset $name" >&2; exit 1; }
done
if [[ -L "$src" || -n $(find "$src" -type l -print -quit) ]]; then
  echo 'Unexpected symlink in KaTeX resources' >&2
  exit 1
fi
mkdir -m 700 "$out"
cp -R "$src" "$out/katex"
diff -qr "$src" "$out/katex"
echo 'Offline KaTeX, license and fonts verified beside the test executable'
