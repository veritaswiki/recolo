# Recolo development documentation

For installation and everyday learning, see the [user guide](https://recolo.wiki/guide/) or [中文使用指南](https://recolo.wiki/zh/guide/).

## Current project and verification status

The source uses Blood 0.0.26 and 22 pinned dependencies. The [f936349 source merge](https://github.com/veritaswiki/recolo/commit/f936349cf5e3009ac7918e12dd4d1b27124084d1) integrates vault integrity, restore protection and concurrent-edit guards. The historical [December 30 CI run 52715371681](https://github.com/veritaswiki/recolo/actions/runs/52715371681) stopped during Fetch locked Blood packages on both macOS ARM64 and Linux; downstream tests did not execute in that run. Check current status in [GitHub Actions](https://github.com/veritaswiki/recolo/actions) and [PR #4 checks](https://github.com/veritaswiki/recolo/pull/4/checks). Reported local regressions are documented in [PROJECT-STATUS.md](PROJECT-STATUS.md). Physical Apple Silicon Mac Layer C acceptance remains pending.

v0.5.3 is the published macOS release. 0.5.4 is the source candidate; `0.7.0-web` and `0.7.0-cloud` identify the local gateway and private cloud Worker, not new stable releases.

The default scheduler is FSRS-7. Hybrid requires a lawful user-supplied [compatible GGUF](BYO-WEIGHTS-GGUF-SPEC.md); the repository does not distribute model weights.

The local Web gateway has no authentication or TLS. Keep it on localhost. Use isolated, synthetic libraries when testing. Full backups include media and history and are not encrypted.

## Build from source

See [BLOOD-UPGRADE.md](BLOOD-UPGRADE.md) for compiler and compatibility details. Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26) and the platform dependencies first. If your local version differs, run `scripts/install-locked-blood.sh` from the repository root and then `export PATH="$PWD/build/blood/bin:$PATH"`. In the repository root run:

### Linux desktop

```sh
scripts/fetch-locked.sh
scripts/build-linux.sh --release
./build/recolo-linux-desktop --gui --vault "$(mktemp -d)"
```

See [LINUX.md](LINUX.md) for dependencies and platform validation.

### Apple Silicon macOS

macOS 15+ with Xcode command line tools:

```sh
scripts/fetch-locked.sh
mkdir -p build
OUT="$(mktemp -d "$PWD/build/mac-dev.XXXXXX")"
scripts/stage-mac-resources.sh "$OUT"
blood --frozen build recolo.app.main --dev -o "$OUT/recolo-macos-dev"
"$OUT/recolo-macos-dev" --gui --vault "$(mktemp -d)"
```

Stage the offline rendering resources when building in a new directory. Existing resource directories are not overwritten. Apple virtual-machine and Linux verification do not replace [physical Mac acceptance](MAC-ACCEPTANCE-RESULT.md); see [GROK-MAC-ACCEPTANCE.md](GROK-MAC-ACCEPTANCE.md) and [MAC-DIAGNOSTIC-RESULT.md](MAC-DIAGNOSTIC-RESULT.md).

### Local Web

Requires Node.js 22+, Blood 0.0.26, Clang, and on Linux OpenBLAS development headers or on macOS Xcode command line tools. Start a synthetic demo in a new directory:

```sh
scripts/run-web.sh --demo --vault "$(mktemp -d)"
```

Open the loopback URL printed by the script. Ctrl+C stops the service. See [WEB.md](WEB.md) for build, testing, backup and recovery, and gateway boundaries.

## Verification

```sh
blood --frozen check
blood --frozen lint apps/desktop pkg/domain pkg/sched pkg/storage pkg/ui pkg/platform_mac
blood --frozen test
blood --frozen test --release
```

See [Linux regression](LINUX.md), [desktop QA3](MAC-WORKSPACE-RESULT.md), [statistics](STATISTICS.md), [interaction research](DUET-INTERACTION-STUDY.md), and [round-two audit](ROUND-2.md). Use synthetic libraries and retain independent backups. [Release signing and updates](MAC-UPDATES.md) describe the actual publishing process; marketing updates do not constitute a release.

The [project status](PROJECT-STATUS.md) is the source for specific acceptance counts and pending work. Package capabilities are defined in `workspace.blood` and individual `package.blood` manifests.
