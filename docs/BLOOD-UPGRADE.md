# Recolo 0.5.2 QA3 · Blood 0.0.26 升级与兼容性验证

2026-12-28 UTC · [候选分支](https://github.com/veritaswiki/recolo/tree/qa/recolo-blood-0.0.26) · [迁移前 QA3](https://github.com/veritaswiki/recolo/commit/49e6a0f6a150ad1497872832d8ceed4e50b02aaa) · [产品代码](https://github.com/veritaswiki/recolo/commit/989b098443d0a2fa2cb6cdf36128e58bb0c24007)

本轮将编译器和 22 个第一方包一起升级到 [Blood v0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26)。保留 Recolo 产品版本、数据结构、复习规则和备份格式。Linux 回归通过。**Mac 真机验收仍为 HOLD**，请在[验收任务书](GROK-MAC-ACCEPTANCE.md)中使用本轮指定的完整提交号。

## 开发环境怎么更新

请先准备平台编译依赖。CI 和 macOS 发布流程按 `package.lock` 的提交获取官方安装脚本，将对应版本安装到 `build/blood`。本机已有 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26) 时可以从版本检查开始。若上游已发布新版，请在单独的开发分支评估下一次迁移，保留本候选的锁文件。

```bash
scripts/install-locked-blood.sh
export PATH="$PWD/build/blood/bin:$PATH"
blood --version
scripts/fetch-locked.sh
blood --frozen pkg fetch --offline
git diff --exit-code HEAD -- package.lock
blood --frozen check
blood --frozen lint apps/desktop pkg/domain pkg/sched pkg/storage pkg/ui pkg/platform_mac
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --no-color --show-output
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --release --no-color --show-output
```

- 实测版本为 `blood 0.0.26 (#9278c48e, store vintage #33f2e756)`。`workspace.blood` 不指定编译器版本，工具链和依赖在升级时一起验证。
- 22 个包都来自 [v0.0.26 对应的源提交](https://github.com/anomalyco/blood/commit/5e39bf1df33b6f948a10ad29dc8060682bf0233d)。其中 14 条锁记录含标签引用，8 条由依赖图引入。包名集合不变，19 个包的内容哈希发生变化。
- `package.lock` 的 SHA-256 为 `ec1f72be89e6fe404648ec9582925881ce4f45c589bd293db40881eb97a10d3d`。
- 在空缓存中直接运行 `--frozen pkg fetch` 会因缺少包来源记录而退出 1。`scripts/fetch-locked.sh` 在临时目录获取依赖，逐字节比较锁文件，再回原目录离线核对。已用独立空目录验证首次安装、再次运行和离线复用。Cursor 环境与 macOS 发布工作流也使用这一流程。

## 源码调整

1. 新编译器会拒绝未声明的直接依赖。按实际引用补齐 `blas`、`ui.tokens` 和 `recolo.domain`。`ui.doc` 只供 UI 测试使用。平台包去掉未用的 `blas.cblas` FFI 许可，由桌面入口提供原生后端。工作区权限没有扩大。
2. 主窗口和辅助窗口改用 `ui.Size`，保留初始尺寸与最小尺寸。输入框测试改用 `ui.doc.Selection`。核对了官方迁移工具的提示，保留原有的哈希更新与协议编码操作。
3. 首轮窗口测试发现一次欢迎页截图早于第一帧。测试现在等待实际绘制，且保存任何截图前都检查画面。用原黑屏做反例，脚本如期拒绝。

## Linux 回归

测试使用隔离的临时库、合成事件与本地测试媒体。以下为 Linux x86-64 上的实测，窗口操作在专用 Xvfb 中执行。

| 范围 | 结果 |
| --- | --- |
| 检查与测试 | `check` 通过，lint 0 条。默认、发布各选择并执行 193 项，各通过 193 项，失败、跳过、拒绝均为 0 |
| 构建 | 无窗口发布版、桌面 `--dev` 和 `--release` 均构建成功。每个二进制各通过两次冒烟与 UTC、洛杉矶、加德满都、上海四时区检查 |
| 发布参数 | Linux 额外使用打包时的 `--release --opt z --lto full` 构建。冒烟、四时区和双后端校验通过 |
| 窗口 | 两种桌面构建各通过 12 组操作。六种尺寸、浅色与深色、中英文切换、输入 `ab 3`、撤销、分离与回收等通过。两种构建各留存 30 张截图，按相同场景两两比对，30 对 RGB 像素一致 |
| 中断与媒体 | 5 次写入中断后恢复。16 MiB 文件备份和恢复各中断一次，重试成功。校验 116 个文件，拒绝 10 个无效源和 15 个损坏备份 |
| 调度 | 合成单步和 48 张候选池两种后端的 `checksum_diff` 都为 0。真实 GGUF 未测 |
| 桌面宿主 | 离线公式及缺资源回退通过。MP3、M4A、WAV、FLAC、Opus 在 1 倍与 1.5 倍速下送入静音接收端，损坏音频被拒绝 |
| 验收工具 | 17 项 Mac 验收脚本测试、23 项卡片按键检查通过。验证了打包计划、图标和离线资源副本 |

窗口的 30 对像素比较只覆盖本次的开发版与发布版。与上轮 0.0.25 存档比较时，输入光标状态、旧版一张详情面板以及少量颜色通道值有差异。两轮的操作断言、事件数和窗口尺寸记录一致。

## 能否继续使用旧备份

用 0.0.25 和 0.0.26 分别编译的程序，在两个方向上读取对方生成的合成备份、重复导出并检查恢复后的事件。两边都使用独立副本，测试前后核对原始样本摘要。

| 对比项 | 0.0.25 → 0.0.26 | 0.0.26 → 0.0.25 |
| --- | --- | --- |
| 7 个卡组、132 张卡、24 条历史事件 | 还原成功 | 还原成功 |
| 同一份备份分别恢复后比较 SQLite | 13 张表共 325 行，差异 0 | 13 张表共 325 行，差异 0 |
| 媒体相对路径、大小、SHA-256 | 11 个文件，16,928,765 字节，差异 0 | 11 个文件，16,928,765 字节，差异 0 |
| 用同一份源库重新导出 | 24 个文件，17,166,349 字节，逐字节一致 | 24 个文件，17,166,349 字节，逐字节一致 |
| 跨版本复核中断恢复库 | 5/5 通过 | 5/5 通过 |

这些结果覆盖合成样本。升级前请保留一份独立的完整备份，避免在唯一的个人库上试跑候选版。

## macOS 验收范围

在 Linux 上执行 `blood --frozen build --release --target aarch64-apple-darwin --emit ir recolo.app.main -o "$OUT"`，其中 `OUT` 指向临时目录下的新路径。按生成的 `MANIFEST.txt` 使用 Clang 19 编译了全部 277 个 LLVM IR 文件。逐一检查 Mach-O 文件头及 `LC_BUILD_VERSION`，均为 64 位 ARM64 目标文件，平台为 macOS，最低版本为 15.0。核对了清单所带的两个 Recolo Objective-C 源文件与仓库原件一致。

这一步只覆盖 Blood 生成的目标文件。Linux 环境缺少 Apple SDK，未编译 Objective-C 宿主、链接 Apple 框架或运行 Mac 可执行文件。

**Layer C: NOT RUN (Linux Orb)** · PASS 0 / FAIL 0 / NOT RUN 12。物理 Apple Silicon Mac 的原生编译、实盘 APFS、AppKit、WebKit、真实音频、跨盘恢复和 DMG 挂载仍待验证。若分配到 Apple 虚拟机，请完成独立的 `diagnose` 并在[虚拟机表](MAC-DIAGNOSTIC-RESULT.md)记录结果。
