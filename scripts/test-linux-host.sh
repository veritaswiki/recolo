#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
platform=pkg/platform_mac
flags=(-std=c11 -Wall -Wextra -Werror -DRECOLO_TEST_SILENT "-I$platform/linux")
# Prefer pkg-config. An isolated toolchain can instead supply its include and
# library search paths through Clang's configuration.
if pkg-config --exists gtk+-3.0 gstreamer-1.0 libxml-2.0 harfbuzz freetype2; then
    read -r -a includes <<<"$(pkg-config --cflags gtk+-3.0 gstreamer-1.0 libxml-2.0 harfbuzz freetype2)"
    flags+=("${includes[@]}")
fi
for mode in live fallback; do
    mkdir -p "$temp/$mode/media"
    python3 - "$temp/$mode/media/tone.wav" <<'PY'
import sys, wave
with wave.open(sys.argv[1], "wb") as wav:
    wav.setparams((1, 2, 8000, 0, "NONE", ""))
    wav.writeframes(bytes(2400))
PY
    if [[ $mode == fallback ]]; then
        flags+=(-DRECOLO_TEST_MISSING_TEX -URECOLO_MATHJAX_ROOT '-DRECOLO_MATHJAX_ROOT="/dev/null"')
    fi
    clang "${flags[@]}" tests/linux/desktop.c "$platform"/linux/*.c "$platform/stub/platform_stub.c" \
        -o "$temp/check-$mode" -lgtk-3 -lgdk-3 -lgdk_pixbuf-2.0 -lglib-2.0 -lgio-2.0 -lgobject-2.0 \
        -lpangocairo-1.0 -lpango-1.0 -lcairo -lgstreamer-1.0 -lxml2 -lfontconfig -lm
    "$temp/check-$mode" "$temp/$mode"
done
