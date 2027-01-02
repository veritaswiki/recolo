# Recolo

**用 Blood 写，往心里记。**

Recolo 是用 [Blood](https://github.com/anomalyco/blood) 语言编写的 Anki 式记忆卡片应用：由 FSRS-7 安排复习，可导入和导出 Anki 卡组，学习库就存在你自己的设备上。

[官网](https://recolo.wiki/zh/) · [使用指南](https://recolo.wiki/zh/guide/) · [下载 Mac 版](https://github.com/veritaswiki/recolo/releases/tag/v0.5.3) · [开发文档](https://recolo.wiki/zh/developers/) · [English](README.md)

![Recolo 中文卡组界面，使用合成学习库](docs/images/recolo-zh.png)

*当前源码版的桌面界面，使用合成学习数据。已发布的 v0.5.3 Mac 版界面与此不同。应用支持英文和简体中文。*

Recolo 是独立项目，与 Anki 官方没有关联，也未获其认可或背书。Anki 是其权利人的商标。

## 获取 Recolo

### macOS：v0.5.3 正式发布版

适用于 macOS 15 或更新版本的 Apple Silicon Mac。

1. 下载 [DMG](https://github.com/veritaswiki/recolo/releases/download/v0.5.3/Recolo-0.5.3-arm64.dmg) 及[对应校验文件](https://github.com/veritaswiki/recolo/releases/download/v0.5.3/Recolo-0.5.3-arm64.dmg.sha256)。
2. 在同一下载目录执行 `shasum -a 256 -c Recolo-0.5.3-arm64.dmg.sha256`，应返回 `OK`。
3. 退出旧版、备份学习库，打开镜像，将 Recolo 拖入应用程序，从应用程序启动。

**v0.5.3 尚未获 Apple 公证。** 如系统拦截，先核实来源和校验值，再按[安装指南](https://recolo.wiki/zh/guide/#mac)仅对此应用选择“仍要打开”，不要关闭 Gatekeeper。自动检查最新版可关闭；安装与重启由用户确认。见 [Mac 更新说明](docs/MAC-UPDATES.md)。

### Linux 桌面和本地 Web

目前通过源码构建，当前 v0.5.3 正式发布未提供对应安装包。见 [Linux 指南](https://recolo.wiki/zh/guide/#linux) 或[本地 Web 指南](https://recolo.wiki/zh/guide/#web)。Web 网关在自己的电脑运行，不可向局域网或公网开放。

如需部署仅所有者可访问的私有 Codex Sites 云端版（使用与本机数据分开的独立学习库），见[私有云端说明](docs/CLOUD.md)。

## 开始学习

1. **创建或导入卡组。** 使用主题名称，通过 `::` 创建层级卡组，或导入 Anki `.apkg`。
2. **创建卡片。** 新建笔记，填入正反面，确认目标卡组并保存。
3. **复习到期卡片。** 先回忆，空格翻面，按 1–4 对应重来、困难、良好、简单；误评可撤销。
4. **每天回来一点。** 查看当天到期数及学习限额，保留独立完整备份。

新学习库默认简体中文。在 **设置 → 外观与语言**，或命令面板搜索 `English` 切换语言。学习数据保留在本地，完整备份未加密。

[学习工作区与快捷键](docs/STUDY-WORKSPACE.md) · [备份恢复](https://recolo.wiki/zh/guide/#backup) · [本地 Web 指南](docs/WEB.md)

## 当前可用功能

桌面工作区支持卡组、笔记、复习与浏览。**0.5.4 源码候选版**新增复习趋势、活动日历和单卡历史等统计功能；**本地 Web 入口仍是源码预览**，不包含在已发布 v0.5.3 安装包中。

[项目进展、真实验证和开发文档](https://recolo.wiki/zh/developers/) · [源码开发和构建说明](docs/DEVELOPMENT.md) · [完整项目进展](docs/PROJECT-STATUS.md)

## 致谢

Recolo 离不开许多人愿意分享的成果。感谢每一位创作和维护这些项目的人。

**用到的项目**

- [Blood](https://github.com/anomalyco/blood)（Anomaly）：Recolo 使用的编程语言、编译器和界面工具包。
- [FSRS](https://github.com/open-spaced-repetition/fsrs-rs)（Open Spaced Repetition）：Recolo 的 FSRS-7 调度移植自其 Rust 版本 fsrs-rs。
- [KaTeX](https://github.com/KaTeX/KaTeX)（Khan Academy 及贡献者）：离线显示卡片里的数学公式。
- [Sparkle](https://github.com/sparkle-project/Sparkle)：Mac 版的应用更新。
- [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk) 与 Adobe 的 [Source Serif 4](https://github.com/adobe-fonts/source-serif)：Web 版和官网使用的字体。
- [Feather](https://github.com/feathericons/feather) 与 [Lucide](https://github.com/lucide-icons/lucide)：部分 Web 图标由它们改绘而来。

**带来启发的项目**

- [Anki](https://apps.ankiweb.net/)：许多学习者熟悉的笔记、卡片和卡组，以及 Recolo 可以读写的 `.apkg` 格式。
- [RWKV](https://github.com/BlinkDL/RWKV-LM)（Bo Peng 及贡献者）与 [SRS Benchmark](https://github.com/open-spaced-repetition/srs-benchmark)（Open Spaced Repetition）：可选 Hybrid 调度所依照的模型设计。
- [Claude Duet](https://claude.com/product/claude-duet)（Anthropic）：视觉方向和部分桌面交互的参考。

列在这里不表示这些项目认可 Recolo 或与 Recolo 有关联。各名称和商标归其权利人所有。许可与版权声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

采用 [MIT 许可](LICENSE)。
