# Recolo

Recolo 是一款本地优先的间隔复习应用。桌面版和本地 Web 版共用同一个原生核心。打开卡组就能看到今天的学习量，可以直接开始复习，也可以查看卡组进度、限额和重置时间。

**简体中文 / English**　新学习库默认中文。切换语言可前往 **设置 → 外观与语言**，或在命令面板中搜索 `English` 或 `简体中文`。

![Recolo 中文统计页，今天学习了 39 张卡，近 30 天共作答 534 次](docs/images/statistics-overview.png)

*图为 0.5.4 候选版在 Linux 桌面上运行的合成学习库。[v0.5.3 安装包](https://github.com/veritaswiki/recolo/releases/tag/v0.5.3)不含下文介绍的源码版统计页和 Web 入口。*

## 当前进展 · 2026-12-30

- **源码进展** 已合入 [f936349](https://github.com/veritaswiki/recolo/commit/f936349cf5e3009ac7918e12dd4d1b27124084d1) 的学习库完整性、恢复保护和多标签页并发编辑检查，并同步 `origin/main` 的 [3d62876](https://github.com/veritaswiki/recolo/commit/3d6287613218c30c041d3ce1c35b634b1c1b132a)。功能、样本和边界见[项目进展与验收状态](docs/PROJECT-STATUS.md)。
- **验证状态** [历史主线 CI 52682379057](https://github.com/veritaswiki/recolo/actions/runs/52682379057) 对应最初合并时的 Blood 依赖下载失败，不代表当前状态。当前验证请查看 [PR #4 检查](https://github.com/veritaswiki/recolo/pull/4/checks)和[仓库 CI](https://github.com/veritaswiki/recolo/actions)。物理 Apple Silicon Mac 验收仍待完成。
- **发行与访问** 已发布版为 [v0.5.3](https://github.com/veritaswiki/recolo/releases/tag/v0.5.3)。0.5.4 候选、网关 `0.7.0-web` 和云端 `0.7.0-cloud` 均属源码进展，无新签名发行包。本地 Web 默认无登录验证，私有云端仅所有者可访问。

## 在浏览器试用

从仓库根目录运行以下命令。需要 Node.js 22 或更高版本和原生核心。首次构建需要 Blood 0.0.26、Clang，以及 Linux 上的 OpenBLAS 开发库或 macOS 上的 Xcode 命令行工具。

```sh
scripts/run-web.sh --demo --vault "$(mktemp -d)"
```

打开终端打印的网址，默认是 <http://127.0.0.1:4173>。这条命令在新目录生成 19 张示例卡，按 `Ctrl+C` 关闭服务。网关默认没有登录验证，请保留本机监听。桌面与 Web 轮流打开同一个学习库，多个浏览器标签页可以共用一个网关。

也可以在 [Codex Sites 私有云端版](docs/CLOUD.md)使用同一套学习界面。首次登录会建立空库。选择「载入示例学习库」即可试用，或在「设置」中导入 Recolo 完整备份。云端使用 FSRS-7，数据与本机分开保存。

## 开始学习

- [项目进展和验收状态](docs/PROJECT-STATUS.md)　当前源码范围、已通过的回归、发版前仍需实测的项目。
- [本地 Web 使用指南](docs/WEB.md)　启动、数据目录、编辑与复习、备份恢复和测试命令。
- [使用指南与快捷键](docs/STUDY-WORKSPACE.md)　建卡、输入答案、撤销、分栏浏览和专注复习。
- [学习统计与 Anki 对照](docs/STATISTICS.md)　用 `⌘6` 或 `Ctrl 6` 查看进度、日历、首答记住率和预计到期，在浏览页核对单卡历史。
- [Linux 桌面构建与测试](docs/LINUX.md)　安装依赖，验证原生窗口和离线公式。
- [桌面 QA3 的改动和回归](docs/MAC-WORKSPACE-RESULT.md)　窄窗、输入、撤销、双语与多窗口行为，Linux 实测和 Mac 待测项。
- [Grok Mac 验收任务书](docs/GROK-MAC-ACCEPTANCE.md)　使用任务发起人指定的完整提交号，区分[虚拟机诊断](docs/MAC-DIAGNOSTIC-RESULT.md)与[真机签收](docs/MAC-ACCEPTANCE-RESULT.md)。
- [审核与迭代记录](docs/ROUND-2.md)　后台重排、按当地时间计算的学习日、完整备份与恢复。
- [交互研究](docs/DUET-INTERACTION-STUDY.md)　从录屏、公开资料和本地结构提炼的操作规则及其验收依据。

默认调度器为 FSRS-7。使用 Hybrid 需要自行提供有权使用的[兼容 GGUF](docs/BYO-WEIGHTS-GGUF-SPEC.md)。仓库不分发模型权重。

## 安装 macOS 版

[下载 Recolo v0.5.3](https://github.com/veritaswiki/recolo/releases/tag/v0.5.3)（macOS 15 或更新版本，Apple Silicon）。先校验镜像，退出旧版，将 Recolo 拖入“应用程序”后从那里打开。**本版尚未获 Apple 公证，首次打开可能需要在“系统设置 → 隐私与安全性”中选择“仍要打开”。** 仅在确认下载来源可信且校验通过后操作。

从 v0.5.2 及更早版本升级需要手动安装这一次。v0.5.3 的 Mac 应用默认每天检查 GitHub 最新稳定版。可在 **设置 → 外观与语言 → 软件更新** 关闭每日检查，或用 **Recolo → 检查更新…** 手动检查。安装和重启由用户确认。详见[更新与发布签名](docs/MAC-UPDATES.md)。

## 从源码运行

本分支已对齐 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26) 和全部 22 个锁定依赖。如果本机版本不同，请在仓库根目录运行 `scripts/install-locked-blood.sh`，再执行 `export PATH="$PWD/build/blood/bin:$PATH"`。详见[迁移与兼容性验证](docs/BLOOD-UPGRADE.md)。请先用临时学习库试用，保留重要数据的独立备份。完整备份含媒体和历史，未加密。

在安装好[桌面依赖](docs/LINUX.md)的 Linux 上运行以下命令。

```sh
scripts/fetch-locked.sh
scripts/build-linux.sh --release
./build/recolo-linux-desktop --gui --vault "$(mktemp -d)"
```

在配有 Xcode 命令行工具的 Apple Silicon Mac 上，从仓库根目录运行以下命令。

```sh
scripts/fetch-locked.sh
mkdir -p build
OUT="$(mktemp -d "$PWD/build/mac-dev.XXXXXX")"
scripts/stage-mac-resources.sh "$OUT"
blood --frozen build recolo.app.main --dev -o "$OUT/recolo-macos-dev"
"$OUT/recolo-macos-dev" --gui --vault "$(mktemp -d)"
```

首次在新目录构建时运行 `stage-mac-resources.sh`，将本地公式资源放在可执行文件旁。已存在的同名资源目录不会被覆盖。macOS 的目标系统为 15 及以上。**物理 Apple Silicon Mac 的 Layer C 验收仍待完成。** Linux 和 Apple 虚拟机的结果不能代替此项签收。

## 开发

```sh
blood --frozen check
blood --frozen lint apps/desktop pkg/domain pkg/sched pkg/storage pkg/ui pkg/platform_mac
blood --frozen test
blood --frozen test --release
```

世界时区、临时库中断恢复、窗口操作和 macOS 实机验收分别记录结果。各包依赖与权限见 [workspace.blood](workspace.blood) 和各包的 `package.blood`。实机测试见[验收清单](docs/GROK-MAC-ACCEPTANCE.md)。代码许可见 [LICENSE](LICENSE)。
