# Omarchy 教程中文学习卡包（非官方）

本目录包含将 [Omarchy](https://omarchy.org/) 官方用户手册整理为简体中文间隔重复学习卡包的源文件、可复现构建脚本与 `.apkg` 成品，可直接导入 **Recolo**（桌面原生端与云端）以及兼容 Anki 的其他客户端。

> **免责声明（非官方 / 无隶属关系）**：本学习卡包为**非官方**社区学习资料，与 Omarchy、Omacom、Basecamp 或 37signals **无任何官方关联、授权或背书关系**。所有卡片均以学习笔记形式用自己的语言重新编写，不包含官方长篇原文复制、图片、图标或商标素材。

## 覆盖版本与采集日期

- **覆盖版本**：Omarchy `v4.6.3`（官方仓库 `omacom/omarchy` `quattro` 分支提交 `ff3dfb2`，最新发行版标签 `v4.6.3`，发布于 2026-12-24）
- **阅读与核验日期**：2027-01-02

## 官方来源与许可说明

| 来源 | URL | 许可 / 权利声明 |
| --- | --- | --- |
| Omarchy 官网 | https://omarchy.org/ | 页面页脚声明：`Omarchy™. All rights reserved.`；品牌页（https://omarchy.org/brand/）声明：`Omarchy is a pending trademark. All rights reserved.` |
| Omarchy 官方用户手册（网页版） | https://omarchy.org/manual/ | 由 `omacom/omarchy` 仓库中的权威文档目录 `manual/` 生成；网页页脚声明 `Omarchy™. All rights reserved.` |
| Omarchy 官方 GitHub 仓库 | https://github.com/omacom/omarchy （原 https://github.com/basecamp/omarchy 重定向至此） | **MIT License**（https://github.com/omacom/omarchy/blob/quattro/LICENSE）：`Copyright (c) David Heinemeier Hansson. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction...` |

Omarchy 仓库的 MIT 许可全文保存在 [OMARCHY-LICENSE](OMARCHY-LICENSE)。

**编写原则**：无论来源许可如何，本卡包仅提炼事实、快捷键、命令、路径与操作概念，以原创简体中文问答与填空卡形式呈现，保留命令、按键名与界面名称为英文原名，每张卡片均附有对应的官方手册页面链接，不复制长段原文、图片或 Logo。涉及磁盘擦除、格式化、删除包/分支/快照/数据或覆盖配置等破坏性命令均标注了 `⚠️ 警告（破坏性操作）`。

## 目录文件说明

- `cards.json`：人类可读的结构化卡片源文件（包含 `id`、`type`、`chapter`、`tags`、`front`、`back`、`source_url` 及元信息）。
- `build_apkg.py`：零第三方依赖的 Python 3 标准库可复现构建脚本（内置字段/语法校验、确定性时间戳与稳定 Note GUID 生成，避免重复导入产生重复卡片）。
- `omarchy-zh.apkg`：构建生成的 Anki / Recolo 兼容卡包（牌组层级：`Omarchy 教程::<章节>`，标签：`omarchy` 及对应章节标签）。

## 牌组结构（共 220 张卡片：152 张 Basic + 68 张 Cloze）

卡包按官方手册全部 51 篇章节归纳为 10 个子牌组：

1. `Omarchy 教程::01 入门与安装`（`getting-started`，21 张）
2. `Omarchy 教程::02 导航、窗口与快捷键`（`navigation-hotkeys`，28 张）
3. `Omarchy 教程::03 桌面工具与系统控制`（`desktop-tools`，20 张）
4. `Omarchy 教程::04 应用与软件管理`（`apps`，24 张）
5. `Omarchy 教程::05 终端、Shell 与 CLI`（`terminal-shell`，26 张）
6. `Omarchy 教程::06 编辑器、开发与 AI`（`editor-dev-ai`，24 张）
7. `Omarchy 教程::07 硬件与系统配置`（`hardware-config`，25 张）
8. `Omarchy 教程::08 主题、字体与外观`（`themes`，18 张）
9. `Omarchy 教程::09 更新、快照与安全`（`updates-security`，20 张）
10. `Omarchy 教程::10 故障排查与常见问题`（`troubleshooting`，14 张）

## 重新构建

仅需 Python 3.10+（无需安装任何第三方依赖）：

```bash
python3 content/omarchy/build_apkg.py
```

脚本会校验 `cards.json` 并确定性地重新生成 `content/omarchy/omarchy-zh.apkg`；由于每张笔记均使用由卡片 `id` 派生的稳定 GUID，在 Recolo 或 Anki 中重复导入同一卡包不会产生重复笔记。
