# Recolo Agent Guidelines

## 1. Toolchain Tracking
- Track the latest official Blood release; do **not** pin `toolchain` in `workspace.blood`.
- Run `blood update` and `blood pkg update` as needed to stay on the latest official Blood toolchain and matching `.Blood` first-party packages, and always commit `package.lock` after dependency updates.
- Run `.agents/setup` to idempotently install or update Blood (and Linux native build dependencies `clang` + `libopenblas-dev`, while keeping `libharfbuzz-dev` absent on headless Linux because Blood `0.0.23` still compiles external C sources with `-fno-gnu-inline-asm`, which clashes with `pkg/ui/linux/ui_linux.h`'s `UI_LINUX_DEP_LIB` `__asm__` macro).

## 2. 6-Package Least-Privilege Boundaries
- `pkg/domain` (`recolo.domain`, `caps: []`): pure domain types, entity UIDs, HLC total order, 92-dim features, Cloze/Math/MD safe HTML, search normalization. Zero IO, zero FFI.
- `pkg/sched` (`recolo.sched`, `caps: []`): `ReviewInput`, FSRS-7, SrsRWKV (`Curve` + `Instant`), GGUF manifest/504-tensor/sentinel gates, baseline queue fairness. Zero IO, zero FFI.
- `pkg/storage` (`recolo.storage`, `caps: [.Clock, .Fs, .Stdio, .Random]`): sole disk-writing core package (`bsqlite` WAL append-only event store, full-fp32 `StateStore`, 32-step tail undo, checkpoints, lossless export/import). Zero FFI.
- `pkg/ui` (`recolo.ui`, `caps: []`, `test_caps: [.Clock]`): Elm-style pure UI state machine and the narrow platform contracts (`SurfaceHost`, `AudioPlayer`, `FileDialog`). No filesystem, SQLite, or Objective-C code.
- `pkg/platform_mac` (`recolo.platform.mac`, `caps: [.Fs, .Clock]`): the only workspace package with a custom C/Objective-C `ffi` block (`mac/*.m` with `-std=c23 -fobjc-arc`, Linux `stub/platform_stub.c`).
- `apps/desktop` (`recolo.app`, `entry: "recolo.app.main"`): sole root entry point wiring top-level `provide` layers. **Never** add an empty `ffi: Ffi {}` block to `recolo.app`.
- **Zero `pkg/objc`**: do not add `objc` as a dependency in Phase 1. Keep native macOS interop in thin auditable `.m` POD C ABI shims inside `pkg/platform_mac`.
- Keep all transitive external `grants` minimal and centralized in `workspace.blood`.

## 3. Open-Source Compliance Redline
- **Never** download, generate, bundle, mirror, or commit any weights trained on `anki-revlogs-10k` (or any license-restricted weights). RWKV weights are strictly BYO local GGUF imports validated at runtime.
- **Never** copy code from unlicensed repositories (such as `srs-benchmark`). Implement clean-room Blood code verified against specifications and synthetic test vectors.

## 4. Three-Layer Honest Verification Gates
- **Layer A (Finite Model Proof)**: `pkg/verify` model checks MUST assert `Proof.assert_proved` (any `Bounded`, `Unknown`, `BudgetExceeded`, or `IncompleteSpace` is a FAIL) and pair each property with a `verify.breaks` mutation gate.
- **Layer B (Deterministic Implementation Evidence)**: `blood check`, `blood test`, `MemFs`/`SimClock` fault injection, golden vector parity, and `FakeShell`/`Tape` UI regressions are empirical test evidence, not formal proofs.
- **Layer C (macOS 15+ Apple Silicon Hardware Sign-off)**: macOS native `blood build recolo.app.main`, hardware microbenchmarks, real APFS crash tests, and AppKit/WebKit/AVFoundation interaction checks must run on real macOS ARM64 hardware. When running in a Linux environment, explicitly report Layer C as `NOT RUN (Linux Orb)` and never fabricate macOS results.
