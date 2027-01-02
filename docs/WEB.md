# 本地 Web 使用指南

Web 版由本机的 Node.js 网关启动一个长期运行的 Recolo 原生进程。页面、公式字体和媒体都从本机读取。卡片、复习历史和调度状态写到指定的学习库，浏览器只保存界面偏好。

需要登录后跨设备学习时，可使用 [Codex Sites 私有云端版](CLOUD.md)。两种运行方式之间可以用完整备份迁移学习库。

## 启动和退出

需要 Node.js 22 或更新版本。已有支持 `--rpc` 的本仓库构建时，可以直接指定 `--bin`。从源码构建需要 Blood 0.0.26 和 Clang。Linux 还需要 OpenBLAS 开发库，Debian 或 Ubuntu 可安装 `clang libopenblas-dev`。Apple Silicon Mac 需要 Xcode 命令行工具。单独运行 Web 无需安装桌面图形库，也无需 `npm install`。

在仓库根目录选择下面的一种用法。

| 目的 | 命令 |
| --- | --- |
| 试用新的合成学习库 | `scripts/run-web.sh --demo --vault "$(mktemp -d)"` |
| 反复使用默认示例库 | `scripts/run-web.sh --demo` |
| 创建或重新打开自己的库 | `scripts/run-web.sh --vault "$HOME/Recolo/日语"` |
| 为已有核心自动选择空闲端口 | `scripts/run-web.sh --bin ./build/recolo-linux --port 0` |
| 查看全部参数 | `scripts/run-web.sh --help` |

脚本会依次查找 `build/recolo-web-core`、`build/recolo-linux` 和桌面构建。找不到时，它会先核对锁定依赖，再编译原生核心。显式指定的二进制不可用时会报错。更新源码后可用下列命令主动重建。

```sh
scripts/fetch-locked.sh
mkdir -p build
blood --frozen build recolo.app.main --release -o build/recolo-web-core
```

打开终端打印的地址，默认是 <http://127.0.0.1:4173>。按 `Ctrl+C` 退出。关掉浏览器标签页后，网关仍在终端运行。临时库不会随服务退出自动删除。

- 普通模式默认打开 `~/.recolo/vault`。示例模式默认打开 `~/.recolo/demo`，仅在没有活动卡组时填充。
- `--vault` 优先于 `RECOLO_VAULT`，两者都覆盖示例库默认值。其他选项支持 `RECOLO_BIN`、`RECOLO_PORT`、`RECOLO_HOST` 和 `RECOLO_DEMO=1`。启动脚本按仓库根目录解析相对路径。
- 网关默认开放给本机程序。Node 入口可通过 `RECOLO_AUTH_TOKEN` 为 API 和媒体设置共享令牌，客户端可发送 `Authorization: Bearer <token>`。内置网页没有令牌登录界面。网关本身不提供账号和 TLS，请保留默认的本机监听。
- 同一学习库一次由一个新版 Recolo 进程打开。切换到桌面端前先退出网关，反向切换时先退出桌面端。旧版本未实现这把锁，升级前请先退出旧版并备份。不要删除运行中学习库的 `.recolo.lock` 文件。

## 复习和编辑

1. 在卡组页创建卡组，`外语::日语` 会创建层级。点卡组的更多菜单可重命名或修改每日上限。每项限额接受 0 至 999999 的整数。
2. 在编辑器填写字段和标签。普通卡支持 Markdown 和数学公式，填空卡可以使用 `{{c1::东京}}`、`{{c2::京都}}`。从浏览器打开某张填空卡会定位到相应的填空序号。
3. `Ctrl+S` 或 `⌘S` 保存当前页签。字段和模板分别保存。模板影响所有使用该笔记类型的卡片，保存前可切换正反面核对。若保存期间继续输入，新增内容会留在同一条笔记的草稿中，请再次保存。
4. 复习时按空格显示答案，再按 `1` 到 `4` 评分。`F` 切换专注模式，`-` 搁置，`@` 暂停。用撤销按钮撤销最近一次有效评分。浏览页支持按状态筛选、批量移动、加减标签、暂停和取消搁置。
5. `Ctrl+K` 或 `⌘K` 打开命令面板。设置页可以切换中英文、主题、减少动画、换日整点和时区。关闭跟随时区后使用保存的偏移量，零点也是有效的换日时间。

**移动和删除**　浏览页移动所选卡片，其他填空或反向卡可以留在不同的卡组。当一条笔记的所有活动卡片移到同一组，笔记的默认卡组也会更新。编辑器中更换默认卡组时，原默认组里的卡片会一起移动，已单独移动的其他卡片保留原位置。删除卡组会同时移除子组，移到范围之外的卡片和关联笔记会保留。页面不提供删除撤销，请先备份。

**多标签页**　可以在多个标签页访问同一个网关。其他页面保存后，卡片列表和复习队列会刷新。如果同一张卡已被评分、笔记或模板已被更改，过期提交会被拒绝。遇到编辑冲突时先复制本页草稿，再重新打开最新内容并合并修改。未保存的输入保留在当前页面内存中，关闭页面前请先保存。

## 数据迁移和恢复

| 操作 | 内容和限制 |
| --- | --- |
| Anki 导入导出 | 在设置页导入或导出 `.apkg`，也可以从卡组菜单导出指定范围。上传上限为 256 MiB。 |
| 完整备份 | 下载 `.tar.gz`，包含记录、复习历史和媒体，包括没有被卡片引用的附件。备份未加密，应单独妥善保管。 |
| 恢复备份 | 接受 `.tar.gz`、`.tgz` 和 `.tar`，要求完整的 `backup.json` 索引。上传上限为 512 MiB，解压后的 tar 上限为 1 GiB，最多 20,000 个文件和目录。超出限制的学习库请使用桌面端备份恢复。 |
| 自备模型 | 仅导入有权使用的[兼容 GGUF](BYO-WEIGHTS-GGUF-SPEC.md)，上传上限为 512 MiB。验证通过的文件保存在学习库下的私有 `.recolo-model-*` 目录。每次成功上传独立保存，模型权重不随备份导出。恢复后默认使用 FSRS-7。 |

**网页恢复会替换当前学习库的记录和媒体。** 先保存草稿、下载当前库的独立备份，再核对设置页显示的路径。首次验证旧备份时，建议运行 `scripts/run-web.sh --vault "$(mktemp -d)" --port 0`，在这个新库中先恢复并核对卡片、复习记录和媒体。网页不接受裸 SQLite 文件或仅含媒体引用的导出。

原生核心会先在同一文件系统的私有目录校验备份，再替换数据库和媒体。若切换期间进程中断，下次打开时会尝试回滚到原库。若看到恢复冲突，请退出所有相关进程，保留整个目录的独立副本，包括隐藏目录、SQLite 附属文件和媒体。不要手动移除 `.recolo-restore-pending`，其中可能保留原始数据。

## 界面约定

颜色、字体、图表和控件的规则见[设计系统](DESIGN-SYSTEM.md)。样式变量集中在 `apps/web/public/css/tokens.css`，页面使用的开放字体随程序在本机提供，不请求外部字体服务。

## 开发验证

在仓库根目录运行。Node 测试使用临时学习库，显式指定 `RECOLO_BIN` 可以确保原生集成测试确实执行。浏览器测试只向临时目录写入示例内容和截图。

```sh
npm --prefix apps/web run check
RECOLO_BIN="$PWD/build/recolo-web-core" npm --prefix apps/web test
python3 -m venv .venv-web
.venv-web/bin/python -m pip install -r scripts/web-requirements.txt
.venv-web/bin/python -m playwright install chromium webkit
.venv-web/bin/python -B scripts/test-web-e2e.py --core-bin ./build/recolo-web-core \
  --engines chromium,webkit --screenshots-dir ./build/web-qa --json-out ./build/web-qa/results.json
```

Linux 上若缺少浏览器的系统库，可参考 [CI 配置](../.github/workflows/ci.yml) 的 `playwright install --with-deps` 步骤。WebKit 的浏览器测试覆盖页面行为，AppKit、实体设备音频和 macOS 输入法仍需单独验收。
