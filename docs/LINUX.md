# Recolo on Linux

The desktop and the headless recovery utilities share the Blood workspace. A
successful headless build alone says nothing about interactive rendering. Use
`scripts/build-linux.sh` for the desktop. It verifies the ELF dependencies and
their resolution before replacing a working binary. In a headless build `--gui`
exits with an error before opening or creating a vault.

## Build on Debian 13 x86-64

Use the official [Blood](https://github.com/anomalyco/blood) release selected
by `package.lock`. To install it for this checkout, run from the repository root

```sh
scripts/install-locked-blood.sh
export PATH="$PWD/build/blood/bin:$PATH"
blood --version
```

Use `scripts/fetch-locked.sh` to populate a fresh cache and validate `package.lock`.
Reserve `blood pkg update` for a deliberate toolchain migration. Ordinary
development machines need the following packages or distribution equivalents.

```sh
sudo apt-get install clang libopenblas-dev pkg-config binutils python3 \
  libwayland-dev libxkbcommon-dev libxcb1-dev libxcb-randr0-dev \
  libdbus-1-dev libgtk-3-dev libharfbuzz-dev libfontconfig-dev \
  libfreetype-dev libxml2-dev libgstreamer1.0-dev \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-libav \
  libgdk-pixbuf-2.0-0 librsvg2-common fonts-noto-cjk nodejs node-mathjax-full \
  mesa-vulkan-drivers
```

Install the C headers and shared library from [wgpu-native v29.0.1.1](https://github.com/gfx-rs/wgpu-native/releases/tag/v29.0.1.1).
On x86-64 the archive used here is `wgpu-linux-x86_64-release.zip`. The
SHA-256 below is for that specific release artifact. Verify it before use.

```sh
echo '95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a  wgpu-linux-x86_64-release.zip' | sha256sum -c -
```

Clang must see `webgpu/webgpu.h` and `webgpu/wgpu.h`, for example under
`/usr/local/include`. The linker and loader need `libwgpu_native.so`.
Blood may filter environment-only search paths when compiling dependencies.
If it reports a header outside the package root, check both the development
headers and Clang's own resource directory. A private prefix inside the checkout
can fail this check even with `-isystem`. In an isolated build environment,
mount the headers under `/usr/local/include` and configure Clang to use the
matching resources, library search path and run path. Rebuild in a fresh build
cache after changing header availability. This project does not install a
system-wide font override.

```sh
scripts/fetch-locked.sh
scripts/build-linux.sh --dev
scripts/test-linux-host.sh
./build/recolo-linux-desktop-dev --gui --vault "$(mktemp -d)"
scripts/build-linux.sh --release
```

Launching requires an X11 or Wayland display and a Vulkan-capable adapter.
Only X11 with software Vulkan was exercised here. Always test with a disposable
vault before opening data that matters. A new vault starts empty.

## What the native checks cover

* The Linux host uses a local Pango/Cairo renderer. It receives the sanitized
  question or answer from the domain layer. A background worker keeps at most
  the newest document and an optional second side of the same review card.
  It submits the requested side first. Two slots let prepared cards flip
  without uploading the same pixels again. Typed comparisons, images, large
  documents and editor previews skip this optimization. Both slots are
  invalidated across edits, theme and width changes, and vault switches.
* The optional offline math backend uses `/usr/bin/node` and
  `/usr/share/nodejs/mathjax-full/js` with base and AMS TeX. A fixed program
  reads the expression from standard input. It does not evaluate user code.
  A missing or invalid formula keeps readable TeX. Images come only from
  checked local media paths. The renderer implements text, emphasis, headings,
  line breaks, lists, tables as text, cloze, math and common raster images.
  It does not implement arbitrary browser CSS, JavaScript or video. Long cards
  have a bounded bitmap and may be truncated.
* `scripts/test-linux-host.sh` uses a fresh fixture, fake texture callbacks
  and a silent GStreamer sink. It checks path confinement, a sequence of 100
  render requests, UTF-8, local pixels, valid and invalid equations, a missing
  TeX installation, audio decode and resource release. It does not certify
  audible output, accessibility tools or a physical display.
* For the extended audio test, run `scripts/test-linux-host.sh --audio`.
  The [test signals](../tests/audio/README.md) are the same files used in the
  macOS sample. MP3, M4A (AAC), WAV, FLAC and Opus must reach a synchronous
  silent sink at both speeds. The test distinguishes startup, elapsed playback
  and decoded duration, and cancels before and during playback. Run on an
  idle host. Overloaded hosts can fail the timing check.
  The production reader uses Linux /proc/self/fd for seekable, pinned media
  and the scaletempo plugin from GStreamer Good for pitch preservation.
* GTK file panels are local only. The Linux host and AppKit/WKWebView share
  the same card, scheduler and vault commands. Linux tests remain Layer B.
  See the [macOS hardware checklist](MAC-LAYER-C-VERIFICATION.md) for physical-device sign-off.

## Repeatable Linux window regression

On a test machine with the desktop runtime, install Xvfb, Xauth, xdotool,
xclip, ImageMagick and Pillow. The test needs permission to run a local
virtual X server. It supplies its own X authority file via xvfb-run and
disables TCP access. No running desktop, existing vault or model is needed.

```sh
sudo apt-get install xvfb xauth xdotool xclip imagemagick python3-pil
python3 scripts/test-linux-ui.py build/recolo-linux-desktop-dev build/ui-dev
python3 scripts/test-linux-ui.py build/recolo-linux-desktop build/ui-release
```

Use a fresh output folder for every attempt. The test captures only Recolo's
own windows. It creates the first UTF-8 note in the editor and extends the
fixture with synthetic rows only after closing its connection. It checks the
typed answer via the private clipboard, reads event counts from SQLite, tests
both appearances at six sizes, and compares selected regions before and after
moving a panel to a tool window. Read `run.json` and inspect the PNGs.
There is no timing or pixel parity claim for another GPU, compositor, or OS.
