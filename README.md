# Recolo

Recolo 是一款本地优先的间隔复习桌面应用。打开卡组就能看到今天的学习量。可以直接开始复习，也可以在右侧查看某个卡组的进度、限额和重置时间。

**简体中文 / English**　新学习库默认中文。切换语言可前往 **设置 → 外观与语言**，或在命令面板中搜索 `English` 或 `简体中文`。

![Recolo 中文统计页，今天学习了 39 张卡，近 30 天共作答 534 次](docs/images/statistics-overview.png)

*图为 0.5.4 候选版在 Linux 桌面上运行的合成学习库。当前公开版为 [v0.5.3](https://github.com/veritaswiki/recolo/releases/tag/v0.5.3)，统计页暂仅在候选源码中提供。*

## 开始学习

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

本分支已对齐 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26) 和全部 22 个锁定依赖。旧版开发环境可先运行 `blood update`，再核对 `blood --version`。详见[迁移与兼容性验证](docs/BLOOD-UPGRADE.md)。请先用临时学习库试用，保留重要数据的独立备份。完整备份含媒体和历史，未加密。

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
