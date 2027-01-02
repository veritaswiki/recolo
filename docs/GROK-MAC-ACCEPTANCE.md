# Recolo 0.5.4 候选版 · Blood 0.0.26 · Grok Mac 验收任务书

**先复测旧版三个问题。** 检查窄窗点击会不会最小化，长按会不会多次翻面或撤回，输入 `ab 3` 会不会误评分。再检查中文工作区、统计与单卡历史、分离窗口、离线公式、调度与备份。请用中文提交脱敏报告和可访问的证据。全套脚本、合成素材和表格都在仓库中，不需要任何旧附件。

**明确执行环境。** 物理 Mac 用 `run` 和[实机表](MAC-ACCEPTANCE-RESULT.md)。再次分到 Apple 虚拟机时继续用 `diagnose` 和[诊断表](MAC-DIAGNOSTIC-RESULT.md)，分别填 V01–V12 和固定的 Layer C 0 / 0 / 12。只有 Linux 或工具不足时用 `probe --out` 交付 HOLD 回执。环境分配不由仓库脚本控制。

## 1. 交付范围与权限

| 项目 | 指定内容 |
| --- | --- |
| 仓库与分支 | [veritaswiki/recolo](https://github.com/veritaswiki/recolo) 的 [main](https://github.com/veritaswiki/recolo/tree/main) |
| 验收提交 | 任务发起人消息中的 40 位 `PIN`。包含本文件和验收脚本。禁止用当前 HEAD 推算 PIN |
| 比较基线 | `v0.5.3` 解引用为 `71349073e4b3d7fcc9e8b79cdb53592ec38d860e` |
| 历史记录 | 旧 VM 回执 `f7b1c270e020c65fe89b428702426c7bcab27f29`。Linux 中间版 `153c674c9fcd793aa4e06c2f297ea3e6fbdc6623`。迁移前的 QA3 为 `49e6a0f6a150ad1497872832d8ceed4e50b02aaa`。历史数据只作复现线索 |
| 产品核对 | `989b098443d0a2fa2cb6cdf36128e58bb0c24007` 已完成 [Blood 0.0.26 迁移](BLOOD-UPGRADE.md)。v0.5.3 引入应用内更新。本次核对[统计、单卡历史](STATISTICS.md)和桌面交互。PIN 应包含基线，0.5.4 仅用于测试包命名，无需对应发布标签 |
| 验收依据 | [交互研究](DUET-INTERACTION-STUDY.md)、[工作区与快捷键](STUDY-WORKSPACE.md)、[第二轮行为与回归](ROUND-2.md)、[Layer C 详细清单第 3 节](MAC-LAYER-C-VERIFICATION.md) |

**只验收和报告**。只需当前仓库代码读取权限和本地测试目录写权限。在自己的空白测试会话使用新克隆和合成数据。不要推送、改源码或锁文件、建 PR、合并、建标签、发 Release、触发发布流程、锁定后端、切换实现或使用任何签名账号。不要把测试结果发布到公开服务。已有清单中的修复和后端决策只作为建议返回。

合入 `main` 和创建 PR 都会触发 [CI](../.github/workflows/ci.yml)。GitHub 托管虚拟机的绿色状态不能确认真机。不要调用 [发布工作流](../.github/workflows/release-macos.yml)。没有仓库读取权限时直接回报在哪一步受阻，请发起人在 Grok 的 GitHub 连接中仅授权这个仓库的内容读取，勿索取令牌或 Cookie。

## 2. 先确认能否做真机测试

1. 查明设备来源，需明确是物理 Apple Silicon Mac、原生 arm64 进程、macOS 15 或更新版本。记录可核实的设备类别、芯片、系统 build 和内存，不要记录序列号。仅有 `uname -m`、云端 Mac 字样或一个参数无法证明物理条件。
2. 在本机实盘 APFS 的专用空目录工作。检查实际底层介质，排除 VM、网络目录、RAM 盘与挂载的磁盘镜像。若要测跨盘恢复，准备另一块允许写入测试数据的实体卷。不要格式化磁盘，也不要连接未获授权的设备。
3. 确认具备与本次锁文件一致的 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26)、Xcode 或 CLT ≥ 16.3、Python ≥ 3.9（sqlite3、zoneinfo 与时区数据）、Git、可用开发工具及 `blood pkg fetch` 所需的包访问。报告实际版本。请在受管测试机预置工具，不要更新仓库依赖或修改全局配置。不要与其他 Recolo 测试并发运行。
4. 确认有已授权的本地图形会话、鼠标键盘、中文输入法、声音和取证能力。缺少 GUI 时仍可在合格实机上跑自动项，其他项目单列。只使用合成笔记、自制非音乐测试声音或获准使用的本地素材。Hybrid 实测限用户明确提供并允许本次使用的本机 GGUF。不得下载、生成、转发或打包训练权重。没有模型则照常验证 FSRS、缺模型提示和合成基准，将真实 H 项留作 NOT RUN。

### 获取并锁定版本

在同一 Bash 会话里，先把发起人给出的完整 SHA 设置为 `PIN`（例如在 Bash 中用 `export PIN=发起人提供的40位提交号`，替换等号右侧全文）。下面命令在当前位置新建私有子目录，出错即停止本段。没有可用 SHA 就报告缺失，不能改测默认分支。已有自动检出的工作区可以只读核对并另建克隆，不要清空工作区。

```bash
set -eu
umask 077
: "${PIN:?Set PIN from the assignment first}"
BRANCH='main'
QA_ROOT="$(mktemp -d "$PWD/recolo-qa.XXXXXX")"
git clone --no-tags --single-branch --branch "$BRANCH" \
  https://github.com/veritaswiki/recolo.git "$QA_ROOT/recolo"
cd "$QA_ROOT/recolo"
git rev-parse HEAD
git merge-base --is-ancestor "$PIN" HEAD
git checkout --detach "$PIN"
test "$(git rev-parse HEAD)" = "$PIN"
test -z "$(git status --porcelain --untracked-files=all)"
BASE=71349073e4b3d7fcc9e8b79cdb53592ec38d860e
test "$(git ls-remote origin 'refs/tags/v0.5.3^{}' | cut -f1)" = "$BASE"
git merge-base --is-ancestor "$BASE" "$PIN"
python3 -B -c 'import hashlib, pathlib, sys
digest = hashlib.sha256(pathlib.Path("package.lock").read_bytes()).hexdigest()
print("package.lock SHA-256", digest)
sys.exit(digest != "ec1f72be89e6fe404648ec9582925881ce4f45c589bd293db40881eb97a10d3d")'
if command -v blood >/dev/null 2>&1; then blood --version; fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PROBE="$PWD/build/probe-$STAMP"
gate=0
python3 -B scripts/mac-acceptance.py probe --expect "$PIN" --out "$PROBE" || gate=$?
echo "probe exit=$gate"
```

Git 核对失败时停止版本验收，保留命令、退出码、实际 HEAD 和脱敏报错。不要切到其他分支。`probe` 默认只读，加 `--out` 会创建独立回执。它检查系统、芯片、虚拟化、容器的底层设备和工具。APFS 卷可以由虚拟盘提供，不能单凭文件系统类型判定。脚本不保存磁盘序列号、卷名和设备标识符。探测通过仍须人工核实机器来源、实盘、存储权限和图形会话。

## 3. 按环境选择一个入口

使用同一 Bash 会话。`OUT` 必须是克隆的 `build/` 下的新目录。在已授权的 GUI 会话保留 `--window`。没有 GUI 则去掉该参数，脚本只会编译窗口夹具。自动检查仅中断它自己创建的合成测试子进程，不要手动结束其他进程。

### 有明确物理依据且 gate 为 0

```bash
test "$gate" = 0
OUT="$PWD/build/mac-$STAMP"
rc=0
python3 -B scripts/mac-acceptance.py run --expect "$PIN" --physical-mac --out "$OUT" --window || rc=$?
echo "automatic exit=$rc"
if test -f "$OUT/run.json"; then cat "$OUT/run.json"; fi
```

### macOS 15+ 原生 arm64 虚拟机或无法确认实盘

即使物理门禁拒绝，也继续进行以下独立诊断。不得传 `--physical-mac`。没有第二块盘、实体键盘、中文输入法或合规模型，仍可做其余检查。

```bash
OUT="$PWD/build/diagnose-$STAMP"
rc=0
python3 -B scripts/mac-acceptance.py diagnose --expect "$PIN" --out "$OUT" --window || rc=$?
echo "diagnostic exit=$rc"
if test -f "$OUT/run.json"; then cat "$OUT/run.json"; fi
```

### Grok Build CLI 诊断启动说明

使用 Grok Build 2.x 的 `grok cloud send` 启动云端诊断任务时，参考 [cloud-send 文档](https://docs.grok.com/build/features/cloud-send)和 [configuration-in-code 文档](https://docs.grok.com/build/agents-window/cloud-agent/configuration-in-code)。PR 诊断任务允许使用已推送的指定分支和外部传入的 40 位 `PIN`。托管 VM 上确认检出干净且提交匹配 `PIN` 后可直接运行，不强制切回 `main` 或重新克隆。正式 `main` 物理 Mac 验收仍按上文单独流程执行。

仓库内的 [.cursor/environment.json](../.cursor/environment.json) 只提供最小回退配置 `"platform": "macos"`，个人或团队环境优先。任务只执行诊断测试，无需模型分析。先确认 `Darwin` 与 `arm64` 和 `PIN`，非 Mac 立即停止。需要时执行 `scripts/install-locked-blood.sh` 并把 `$PWD/build/blood/bin` 加入 `PATH`。将日志写入 `build/`，读取 `run.json`，不要输出或打包任何凭据。

```bash
(
  set -eu
  : "${PIN:?Set 40-char hex PIN first}"
  case "$PIN" in *[!0-9a-fA-F]*) echo "invalid PIN" >&2; exit 2 ;; esac
  test "${#PIN}" = 40
  BRANCH="$(git symbolic-ref --short -q HEAD)"
  test "$(git rev-parse HEAD)" = "$PIN"
  test -z "$(git status --porcelain --untracked-files=all)"
  test "$(git ls-remote origin "refs/heads/$BRANCH" | awk '{print $1}')" = "$PIN"
  grok cloud send --model grok-4.7 -m "仅跑测试，不做分析。先确认 uname -s=Darwin、uname -m=arm64、工作区干净且 HEAD 等于 $PIN，否则立即停止。按需运行 scripts/install-locked-blood.sh 并 export PATH=\"\$PWD/build/blood/bin:\$PATH\"。有 GUI 会话时加 --window，执行 python3 -B scripts/mac-acceptance.py diagnose --expect $PIN --out build/diagnose-pr，把日志留在 build/，最后读取 build/diagnose-pr/run.json。不要改动代码、推送或输出凭据。"
)
```

### Linux、其他系统或工具不足

探测退出 2 时先确认是否符合上一段的诊断条件。若不能，执行 `OUT="$PROBE"`，直接到第 5 节，补充条件与阻碍后打包。Linux 明确写 **Layer C: NOT RUN (Linux Orb)**。版本不符、工作树污染或脚本自身异常不属于环境不足，保留原始退出码及错误。没有生成回执时按模板在对话里直接报告。

### 如何读结果

在空缓存上，Blood 0.0.26 的 `--frozen` 无法补取缺失的包来源记录。两条入口均调用 `scripts/fetch-locked.sh`。缓存齐全时直接离线验证，需要下载时只在临时清单副本上运行 `blood pkg fetch`。锁文件必须与仓库逐字节一致，随后在原目录执行 `blood --frozen pkg fetch --offline`。请保留任何失败输出，不能使用 `pkg update` 更换版本。

- `run` 正常路径有 10 个外层步骤，物理检查封装在 `layer-c` 中。`diagnose` 正常路径有 24 个独立步骤，分别保存 `tests.log`、`build-dev.log`、`link-release.log`、`recovery.log`、`rwkv.log` 等日志，不进入硬件签收脚本。两条路径都使用 `--frozen`。裸 `blood build` 会优化，开发与发布必须显式使用 `--dev` 和 `--release`。
- 0 表示所选模式自动检查通过，仍待手工取证。1 表示失败或结果不全。2 表示环境或调用条件不足。保留首次失败，换新 `OUT` 复测。独立且安全的项目可以继续。诊断命令的失败单独报告，不改变真实机器的计数。
- `run.json` 中 `steps` 是进程退出码，`checks` 含内容检查，`totals` 是实际测试计数。核对 Blood 版本、模式、窗口夹具参数、UTC、SHA、二进制和镜像哈希。`auto/layer-c-report.md` 仅在实机流程生成，4–7 是待执行项。保留原件，另填 `share/REPORT.md`。跳过中断、跳过构建、空跑以及历史结果均不能用于签收。

| ID | 自动项与检查方法 | 通过依据与本地证据 |
| --- | --- | --- |
| C1 | 工具、清单、依赖、检查、lint、默认与发布全量测试、两种原生编译、各自 `otool -L` 和双次 `--smoke` | 用例结果缓存关闭，两套均应 picked = executed = passed = 244，failed / skipped / refused 均为 0。零 lint、零原生编译警告。逐一确认 AppKit、CoreFoundation、CoreGraphics、CoreVideo、Foundation、QuartzCore、WebKit、AVFoundation、Accelerate。实机见 `auto/item1-build.log`、`auto/tests.log`、`auto/linkage*.log`、`release-tests.log` |
| C4–C6 | 检查 `card-host.log`，区分编译与窗口执行 | 带 `--window` 时无库夹具检查原生 520×440 按钮边界、选区后的按键、合成组合输入、过期消息、20 次同页翻面、焦点、遮罩、双语与离线 KaTeX。需另做应用内和实体键盘检查 |
| C2 | 发布版 `--bench-rwkv`、benchmark 与 rwkv 筛选测试，另跑 `--bench-all` | 报 single_step 和 pool48 各自 SimdF32x4 / BlasLive 的 P50、P95、checksum_diff、样本数。检查数值有限、P95 ≥ P50、两个筛选套件非空通过。参考仓库合成测试的差异界限，单步 < 1e-4、池 < 1e-3，硬件若异常或超出则保留原始输出、复测并说明。附 `auto/rwkv.log`、`auto/item2-bench.log`、`bench-all.log`。记录检索、渲染与 48 卡重排时间。不要用合成基准代替真实模型延迟 |
| C3 | 真实 APFS 上五次写入 SIGKILL，再在 16 MiB 复制途中各中断一次备份与恢复 | 每次回执都有序。已提交可以比已确认多一条，不能少。SQLite 完整性、外键、分片、清单、CRC 和重放一致。无半成品发布、无覆盖，重试哈希和记录一致。额外核对 116 个媒体文件，拒绝 7 类非法源和 15 类损坏备份。见 `auto/item3-apfs-sigkill.log`。这是进程中断，未模拟断电 |
| L | 开发和发布二进制各执行 `check-study-clock.py`，按进程设置 TZ 并真实评分、撤销 | UTC、America/Los_Angeles、Asia/Kathmandu、Asia/Shanghai 均与 zoneinfo 一致。见 `clock-dev.log` 和 `clock-release.log`。后续另测真实换日与唤醒 |
| D | 以 `0.5.4` 为测试文件名版本，`--release --opt z --lto full` 打包并运行包内冒烟。子进程排除 Apple 签名、公证变量、KaTeX 和优化参数覆盖 | `_blood_mac_nswindow` 必须为强符号。仅 ad-hoc 签名，包内有图标、KaTeX、许可、字体和 Sparkle.framework。`codesign --verify`、`shasum -a 256 -c` 和 `hdiutil verify` 成功。见 `package.log`、`checksum.log`、`image.log`。仍需挂载测试 |

## 4. 用真实窗口验收

**应用只允许显式指定合成库。** 不双击应用，不省略 `--vault`，不操作原来就在运行的 Recolo。不要手改数据库。若无法生成某个二进制文件，可以继续用成功的那个诊断，标注具体构建。先用新库试首次启动，结束后正常退出并确认该进程已结束。

```bash
BIN="$OUT/auto/recolo-macos"
(cd "$QA_ROOT" && unset RECOLO_KATEX_DIR && exec "$BIN" --gui --vault "$OUT/gui") >"$OUT/gui.log" 2>&1 &
APP_PID=$!
echo "test pid=$APP_PID"
```

检查 `sample.log`。`sample` 步骤从已标记的合成中断测试库中只读获取表结构、内置模板和 FSRS 默认参数，另建 7 组、132 张卡、24 条历史评分、11 个媒体文件。应用实际备份、恢复后，核对数据库和每个文件的 SHA-256。保留 `sample/backup` 完好。只操作 `sample/restored` 或从原件恢复出的新副本。初始总数是夹具预期，必须用本次日志核实。

```bash
wait "$APP_PID"
VAULT="$OUT/sample/restored"
test -f "$VAULT/recolo.sqlite3"
BIN="$OUT/auto/recolo-macos-release"
(cd "$QA_ROOT" && unset RECOLO_KATEX_DIR && exec "$BIN" --gui --vault "$VAULT") >"$OUT/sample-gui.log" 2>&1 &
APP_PID=$!
echo "test pid=$APP_PID"
```

`⌘K` 搜索卡组名，回车选择后按 `⌘2`。`输入练习` 有六张输入题，`音频检查` 有五种答案音频及故意损坏的 `broken.wav`，`长列表` 有 108 张卡及公式、挖空与长标题。QA::A、QA::B 各有 2 张到期和 4 张新卡。另在空库中手建反向、多空、纯中文和超长卡面。缺失的夹具不阻断独立的手工建卡。初始库 SQL 核对仅限该会话所建测试库，建议在正常退出后执行。

```bash
sqlite3 -readonly "$VAULT/recolo.sqlite3" \
  'SELECT (SELECT count(*) FROM cards), (SELECT count(*) FROM review_events), (SELECT count(*) FROM event_retractions);'
```

### 先复现旧 VM 的 3 个缺陷

| ID | 步骤 | 成功标准 |
| --- | --- | --- |
| U / V01 | 在 520×440 逻辑点的复习页，浅色和深色各点击左上角 **卡组** 标签中心 4 次。每次重新进入复习。再试 English 的 Decks。检查独立清单的 320 点最小宽度，缩放或换屏后重复 | 记录每次实际窗口尺寸、比例、系统按钮最右边界、首个可点击元素的最左边界。相同坐标系下至少有 8 点间隔，点击均导航正确，零最小化。若控件仍重叠，先记录截图，停止危险点击 |
| C4 / V02 | 普通卡上先准备 4 笔新评分。长按一次空格、一次 ⌘Z、一次 3，再各试两次刻意短按。在原生卡面和 WebKit 选区后分别测。用合成事件时另列 2–10 次重复、各两轮，记录事件的 repeat 标识 | 一次长按只改变一面、撤一条或评一张，连续短按分别生效。翻面前数字不提交。新的问题不会被前一张的连按误评。列出起止面、事件总数和撤回数 |
| C4 / V03 | 在 `输入练习` 不先点击，直接输入 `ab 3`，分别在初次、下一题、退出命令面板后做。回车核对，再按 3。下一题打字时按 ⌘Z，随后用 ⌘K 搜 `撤销评分` 运行。再试弹出清单并返回 | 输入时空格、数字、R、@、- 留在字段。按回车前误评分 0，按 3 后只新增 1 条。文本撤销不修改评分，显式撤销增加 1 条撤回，输入焦点可继续用。核对旧版 3/3 的复现率 |

### 工作区与交互

- 在 `设置 → 外观与语言` 切换简体中文 / English，或用 ⌘K 搜 `English`、`简体中文`，重复选择当前语言。保持输入草稿、学习范围和用户内容。检查文件面板标题、空状态、错误信息、双窗和重启后的偏好。系统自带控件可能沿用系统语言。
- 主窗宽 1280 点时打开 `学习清单`，点一行，只看详情再返回。记录选中行是否从原位展开并回到原行，中央任务和滚动位置是否稳定。检查快速反向点击和减少动态效果。切换**查看**和**打开卡组**应有不同结果。参考录屏 01:43.53–01:46.93 的关系见[交互研究](DUET-INTERACTION-STUDY.md)，无需原视频。
- 浏览卡片，定位一张有公式的卡。核对标题、序号和上一张 / 下一张。拖动左右分隔线，分离清单再放回，分别在独立窗使用 Esc、⌘W 和系统关闭。检查焦点、返回位置、没有第二个评分入口。主窗从 812 缩到 811 点再打开清单，应能以小窗查看。切回宽窗再停靠。
- 验证 ⌘B、⌘I、⌘[、⌘]、⌘N、⇧⌘F。专注时隐藏侧栏，退出恢复。复习页的进度不泄露浏览卡片背面。快速切卡、翻面、改主题、打开遮罩和关闭的组合不应串卡。按键和鼠标路径均需测试。

| ID | 操作 | 预期和取证 |
| --- | --- | --- |
| U | 在 520×440、640×480、800×600、1080×720、1440×900、1920×1080 的浅色和深色下检查主流程。至少在最窄与常用尺寸走完空库建组、加卡、学习、浏览、编辑、设置、统计。检查键盘 Tab、⌘1–6、⌘S、⌘K、Esc，选中行 Study、窄窗预览、长文字和固定评分栏 | 记录 12 个组合及实际可达的逻辑尺寸。显示器够不到的尺寸单列 NOT RUN。关键操作无遮挡、无截断误导或死路。翻页、筛选、批量操作目标准确，删除需确认。在未保存笔记和模板时切页、切卡、关闭再取消，草稿仍在。报告每个失败任务的点击路径和截图 |
| C4 | 点卡片空区、选中文字并 ⌘C，反复用 Space、1–4、R、⌘Z、⌘K。翻面前按数字，长按快捷键，打开命令面板后在其上点击和滚动。试反向卡和多挖空 | 分别统计输入命中数。有效按键全部响应，题面无答案或答案音频泄漏，未翻面不评分，下一张不受连按影响。弹层无点击或滚动穿透、焦点丢失和合成抖动。穿透则 FAIL，提交录屏和快照回退建议 |
| C5 | 参照清单 Item 5 加入本地公式、Cloze 和转义测试文本。用保留域 `example.invalid` 作为外部引用，在授权的进程级工具里观察加载，复核本地资源。从仓库外启动两种二进制，各快速翻面 20 次，切换深浅色和减少动态效果 | 网络观测覆盖卡片与相关 WebKit 进程。外部请求、脚本执行和闪白次数均为 0，离线 KaTeX 和本地图片可用。仅关闭网络或抓一个瞬间不足以证明无请求。不要采集其他应用流量 |
| C6 | 使用原生拼音或双拼输入“测试 RWKV {{c1::记忆稳定性}} $R(t)$”，检查预编辑、候选框和实时预览。笔记与模板分别试 CRLF、Tab、+ Line、Join ↑、普通 ⌘V、Paste lines 和 Paste at end，保存再开 | 候选框跟随光标，无漏字或重复粘贴，撤销仅影响当前字段。普通单行粘贴保持单行，多行粘贴保留未修改的内容与原始换行。记录保存前后差异 |
| C7 | 分别试本地 MP3、AAC/M4A、WAV、FLAC、Opus 的 1.0× 和 1.5×。播放中翻面、评分、撤销、切卡，另试截断文件和指向不存在合成文件的越界引用。工作完成后静置 60 秒 | 无串音、残留或崩溃，错误有反馈。翻面后用重播旁的 1× / 1.5×，从低音量开始。记录每种格式的实际时长与设备，虚拟输出和静音接收端不能证明听感。记录进程 CPU 均值和峰值，目标均值 < 0.5%。用可用的系统跟踪工具验证 CADisplayLink 无持续唤醒，16 ms 排序和 150 ms 传输定时器停止。保留每分钟学习时钟检查。不能由 CPU 推断显示链路 |

### U / V06 · 统计与单卡历史

在合成库按[统计说明](STATISTICS.md)复验，计入物理机 U 或诊断 V06。保留原来的 12 行，未执行的子任务单列原因。

1. 空库用 ⌘6、侧栏和命令面板打开统计。检查无记录、无计时和首答无样本时的提示。建立同一父卡组下的 A、B 两个子组，每组各建一张普通卡。只在 A 作答一次，评“良好”。
2. 在统计里分别选 A、B、父组和全部卡组。记录作答次数与学习卡数，预期各为 1、0、1、1。新卡首次学习不贡献首答记住率样本。返回复习，确认原学习范围和队列未被统计筛选改变。
3. 切换四个页签、时间范围、趋势指标和到期跨度。点柱、日期和小时，核对日历与概览的今天数据，核对卡片状态总数。查看浏览页中 A 的单卡历史。返回复习撤销刚才的评分，再打开统计与详情，预期作答和有效历史都回到 0。重启复核。若有超过 8 条有效记录的测试卡，翻页核对顺序和重复项。
4. 在六个尺寸和深浅外观检查标题、数字、时间筛选、日历格子、图例和滚动。最窄和常用尺寸均试简体中文及 English。报告实际尺寸、输入方式、前后计数和脱敏截图文件名，注明哪些步骤仅在虚拟机完成。

### H · Hybrid 后台重排

1. 用 FSRS-7 先做对照。进入 设置 → 调度（Settings → Scheduling），按[本地模型约束](BYO-WEIGHTS-GGUF-SPEC.md)导入获准的 GGUF，必要时等重建结束，再选 RWKV Hybrid。禁止从互联网找模型或绕过导入门禁。保留实际成功或拒绝信息，隐藏模型路径。
2. 录制从 Study 到首卡、重排中到完成的过程。候选上限 48。排序返回时保持输入焦点、选区、题面、已显示答案、音频与计时，当前卡不能被替换。评分后检查后续卡是否仍满足牌组、到期、限额和公平性。记录端到端耗时及测量方法，不能可靠读到的后台耗时单列。
3. 反复执行翻面、评分、撤销、切组、导入合成资料、切回 FSRS。检查旧分数不回写、迟到结果不改变当前队列、重排失败可继续学。复习卡和新卡均充足时观察默认 5∶1 插卡。Again 后不足 60 秒且未展示另外两张时，有其他合格卡就不应提前重现。单卡和全体冷却的防死锁行为分开记录。

### L · 每日限额和本地学习日

1. 在 卡组 → 每日限额 将父组设为每日新卡 1、复习 1，子组有更高余额。先后从 A、B 和 All decks 进入。答 A 的新卡后，B 不能再消耗父组新卡额度。撤销后应返还。再次作答后移动卡片，原事件仍在原牌组和原学习日计费。新卡首答扣新卡，以后的有效复习、重学、提前复习扣复习额度。
2. 分别把新卡、复习设 0、恢复非零，检查暂停、已用额度和列表 / 队列一致。试负值、空白、abc、999999 和 1000000，合法整数范围为 0–999999。空队列等待一张卡到期，检查倒计时或当地时间和自动补充。
3. 按当地时间分别观察 23:59 → 00:00 和 03:59 → 04:00。默认只在 04:00 换学习日，合格当前卡保留题面、已输入及已翻面状态。记录换区、休眠唤醒前后的 UTC 偏移、当地时间、限额、历史和下一张卡。以已知跨春季跳时和秋季重复小时的合成历史检查每条导入记录。
4. 不修改主机日期或时钟。只在获明确授权的隔离机上临时切系统时区，结束后恢复。观察不到真实边界、未获授权换区、没有历史或没有唤醒条件时，对应子项填写 NOT RUN。按进程设置 TZ 的四时区结果和模拟时间用例分栏回报。

### M · 媒体备份与恢复

以已确认的合成库 `$VAULT` 为源。`sample/restored/media` 已含嵌套 16 MiB 文件、未引用文件、同名异目录、零字节文件、测试音和一份故意不可播放的 WAV。损坏音频内容不会使完整备份失效，媒体一致性按字节验证。测试前先对完好的样本核对一次。

```bash
python3 -B scripts/qa-sample.py check "$OUT/sample/backup" "$OUT/sample/vault" "$VAULT"
```

1. 在 **设置 → 学习库** 分别取消选择器。再执行完整备份，在库外的新目录保存。先评分再撤销，记录所有历史事件、撤回和有效复习三个数。完成提示应区分历史与当前有效记录。复制期间追加一次评分，核对备份快照和之后的原库。检查关闭时的继续使用和传输结束后退出。时间太短则只在已关闭的合成库中增加测试数据，重新开始备份。
2. 保留完整的未加密目录，包含 `backup.json`、`records/` 和 `media/`。选择外层文件夹，恢复到新位置。另在授权的第二块可写实体盘重复。两个 APFS 卷可能属于同一物理盘。未点 **打开恢复的学习库** 前原库保持打开。新库应使用 FSRS-7，保留模板、评分、撤回和媒体，且不含本机模型或旧库的运行中数据库。
3. 关闭测试进程后，把 `BACKUP` 和 `RESTORED` 设为本次 GUI 生成的实际目录。两次恢复分别运行下列只读核对。记录文件数量、总字节和逐文件差异。脚本独立读取文件并比较相对路径、字节数和 SHA-256。它不替代对历史事件、有效复习和可听输出的核对。

```bash
python3 -B scripts/qa-sample.py check "$BACKUP" "$VAULT" "$RESTORED"
```

4. 在五份不同的合成备份副本上分别改媒体一个字节、移走嵌套文件、截断索引、移走索引和改事件文件。恢复应拒绝，不覆盖原库，不发布残缺目录，不静默当作旧格式处理。记录缺文件时是否显示相对路径。完整原件重试应成功。不要在复制中修改媒体或用隐藏暂存目录恢复。
5. 独立执行 **仅导出数据 → 仅恢复数据**。打开新库后核实历史可用，媒体仅有引用，原库未变。完整和仅数据恢复、同盘和跨盘、确认关闭和取消关闭分行汇报。

### D · 测试 DMG

先运行 `scripts/verify-macos-release.sh 0.5.4 "$OUT/package"`。它会校验并只读挂载测试镜像，运行冒烟与时区检查，在临时目录用独立标识符启动不联网的更新测试宿主，验证双语菜单、每日检查开关和延迟重启，清理后再进行以下人工检查。不要把模拟的回调计为真实的跨版本安装。

仅在自动打包、签名校验和镜像验证都成功后操作。关闭之前启动的应用。使用测试包本身，避免仓库目录下的同名资源掩盖打包遗漏。禁止安装到 Applications、关闭 Gatekeeper 或修改隔离属性。

```bash
DMG="$OUT/package/Recolo-0.5.4-arm64.dmg"
mkdir "$OUT/mount"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$OUT/mount" "$DMG"
codesign --verify --deep --strict "$OUT/mount/Recolo.app"
test -s "$OUT/mount/Recolo.app/Contents/Resources/katex/katex.min.js"
test -s "$OUT/mount/Recolo.app/Contents/Resources/Recolo.icns"
(cd "$QA_ROOT" && unset RECOLO_KATEX_DIR && open -n "$OUT/mount/Recolo.app" --args --gui --vault "$OUT/gui-dmg")
```

在“设置 → 外观与语言 → 软件更新”确认只读镜像提示移入“应用程序”，不得尝试原地安装更新。确认没有自动检查请求。裸二进制、冒烟程序和只读镜像的 C5 卡片渲染必须继续离线。核实进程实际来自该挂载包，使用新库完成建卡、离线公式、复习和正常退出。失败也要在关闭该测试进程后卸载本次挂载。若系统安全策略阻拦，记录原始提示，禁止绕过。请在原会话单独执行以下收尾命令。

```bash
hdiutil detach "$OUT/mount"
git rev-parse HEAD
git status --porcelain --untracked-files=all
test "$(git rev-parse HEAD)" = "$PIN"
test -z "$(git status --porcelain --untracked-files=all)"
```

## 5. 怎样回传

1. 填写 `"$OUT/share/REPORT.md"`，保留表头与编号。实机将 `@DECISION@` 换成 GO、HOLD 或 NO-GO 并保留加粗格式，填写 [12 项实机表](MAC-ACCEPTANCE-RESULT.md)。诊断填写 [V01–V12](MAC-DIAGNOSTIC-RESULT.md)，保留报告开头的 HOLD 和物理项 0 / 0 / 12。仅探测时在自动回执末尾补充缺口。未测写 NOT RUN 与原因。若脚本受阻，直接在聊天里交表和日志。
2. 归档前逐文件审阅 `run.json` 和 `share/`。把必要的日志摘录、测试应用截图、短录屏和缺陷证据**脱敏后**放进 `share/` 同一层。示例文件名为 `C1-build.log`、`C2-bench.txt`、`C3-recovery.txt`、`H-switch.mov`、`L-clock.png`、`M-compare.txt`、`D-verify.txt`。原始 `diskutil info` 含卷名、UUID 等信息，只保留 APFS 和介质判断所需的脱敏行。原始路径、用户名、个人通知、账号、证书、凭据、模型、数据库、备份、测试库、DMG 及未审阅的文件均不要附上。
3. 文件名只用英文字母、数字、连字符或下划线加一个小写扩展名。允许 md、txt、log、json、png、jpg、mov、mp4。拒收目录、软链接和硬链接。脚本只打包 `run.json` 和 `share/`，不会筛除截图中的敏感信息或上传任何文件。若收据本身包含敏感内容，跳过归档，改交手工脱敏的文字和附件。
4. 打包前再次核对 SHA 和工作区。执行后验证 ZIP，读取真实字节数和 SHA-256。在本次私有会话通过可访问附件交给发起人。若工具无法传附件，直接粘贴报告与脱敏关键日志，写明证据缺口，不能只给远端临时路径。

```bash
python3 -B scripts/mac-acceptance.py pack --expect "$PIN" --out "$OUT" --reviewed
(cd "$OUT" && unzip -t evidence.zip && shasum -a 256 -c evidence.zip.sha256 &&
  wc -c evidence.zip && cat evidence.zip.sha256)
```

### 判定规则

每行优先报告已观察到的 FAIL，其次是条件不足或仍有必测子项缺失的 NOT RUN。只有子项全测且符合预期、证据足够才算 PASS。

| 结论 | 含义 |
| --- | --- |
| NO-GO | 已证实候选存在阻断问题，例如无法构建、数据损坏、错扣额度、误评分、真实外连或关键路径崩溃。列出最小复现、影响和最先修复项 |
| HOLD | 证据不足、环境受阻、版本不符、需要复测，或仍有未通过项而尚未明确是否阻断。列出缺口和最低补测条件 |
| GO | 指定提交可核实，12 项全部通过、证据充分、无 P0 / P1，建议进入人工发布评审。没有发布授权 |

严重性按影响区分。P0 为数据丢失、隐私泄漏或不可恢复损坏。P1 为构建、主要学习与恢复流程被阻断，或产生错误数据。P2 为有可行绕行方式的功能或体验缺陷。P3 为轻微视觉或文案问题。先保留首次失败，再用独立新目录复测，报告失败次数 / 总次数，不以重跑覆盖历史。

**聊天回复顺序**　首行写 `GO / HOLD / NO-GO｜完整 SHA｜PASS n / FAIL n / NOT RUN n`。随后给真机依据、最重要风险、12 项表格、后端性能表、缺陷、未测条件和下一步，最后附 `evidence.zip` 与哈希。无真机时首行写 `HOLD｜完整 SHA｜Layer C PASS 0 / FAIL 0 / NOT RUN 12`，第二行写 `诊断命令 PASS n / FAIL n / NOT RUN n｜V01–V12 PASS n / FAIL n / NOT RUN n`。说明仓库是否可读、实际环境和缺失条件。即使诊断发现阻断问题也须如实列为缺陷，实机计数保持原样。
