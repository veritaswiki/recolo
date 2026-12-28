#!/usr/bin/env bash
# Fail closed if Blood compiled its headless host on a partial development image.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -s) != Linux ]]; then echo 'Linux required' >&2; exit 2; fi
mode=--release
case "$#" in
    0) ;;
    1) case "$1" in --dev|--release) mode=$1 ;; *) echo 'usage: scripts/build-linux.sh [--dev|--release]' >&2; exit 2 ;; esac ;;
    *) echo 'usage: scripts/build-linux.sh [--dev|--release]' >&2; exit 2 ;;
esac
for tool in blood readelf ldd; do
    command -v "$tool" >/dev/null || { echo "Missing $tool. See docs/LINUX.md." >&2; exit 1; }
done
mkdir -p build
out=build/recolo-linux-desktop
if [[ "$mode" == --dev ]]; then out+=-dev; fi
tmpdir=$(mktemp -d build/.linux-build.XXXXXXXX)
trap 'rm -f -- "$tmpdir/recolo"; rmdir -- "$tmpdir"' EXIT
blood --frozen build recolo.app.main "$mode" -o "$tmpdir/recolo"
needed=$(LC_ALL=C readelf -d "$tmpdir/recolo")
for name in wgpu_native xcb xkbcommon wayland-client harfbuzz freetype gtk-3 gstreamer-1.0 cairo pangocairo-1.0 xml2; do
    if ! grep -Fq "[lib$name.so" <<<"$needed"; then
        echo "Incomplete desktop host, missing lib$name. See docs/LINUX.md for headers and libraries." >&2
        exit 1
    fi
done
resolved=$(LC_ALL=C ldd "$tmpdir/recolo")
if grep -q 'not found' <<<"$resolved"; then
    grep 'not found' <<<"$resolved" >&2
    exit 1
fi
mv -- "$tmpdir/recolo" "$out"
echo "Verified desktop host in $out ($mode)"
printf 'Start with %s --gui --vault /path/to/your/vault\n' "$out"
