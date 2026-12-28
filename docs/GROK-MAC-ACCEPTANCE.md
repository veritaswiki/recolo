# Recolo v0.5.2 第二轮 · Grok 真机验收任务书

**本轮要回答的问题**　这份指定提交在真实 Apple Silicon Mac 上能否稳定复习、正确扣减限额、在中断后保护学习记录和媒体，并在常用窗口下完成主要任务？结论用于决定是否进入合并评审。请用中文答复，提交[验收回执](MAC-ACCEPTANCE-RESULT.md)和脱敏证据。

## 1. 交付范围与权限

| 项目 | 指定内容 |
| --- | --- |
| 仓库与分支 | [veritaswiki/recolo](https://github.com/veritaswiki/recolo) 的 [qa/recolo-v0.5.2-round2](https://github.com/veritaswiki/recolo/tree/qa/recolo-v0.5.2-round2) |
| 验收提交 | 任务发起人消息中的 40 位 `PIN`。包含本文件和验收脚本。禁止用当前 HEAD 推算 PIN |
| 比较基线 | `v0.5.2` 解引用为 `08e83d29122c80a76e01a5358b9051a96dab7510` |
| 已推产品 | `7432bf3` 首轮修复，`eb208baa2e55ae97c52c0f88aa2a07d114d04405` 第二轮功能与 UI，`23eb6b3308a3d90e83b0b285d93e2b9fd8cedafc` 补齐 Linux CI 步骤。后续验收文件不改变应用、平台桥接、资源、构建清单和锁文件 |
| 验收依据 | [仓库约定](../AGENTS.md)、[首轮审核](V0.5.2-AUDIT.md)、[第二轮行为与回归](ROUND-2.md)、[Layer C 详细清单第 3 节](MAC-LAYER-C-VERIFICATION.md) |

**只验收和报告**。只需当前仓库代码读取权限和本地测试目录写权限。在自己的空白测试会话使用新克隆和合成数据。不要推送、改源码或锁文件、建 PR、合并、建标签、发 Release、触发发布流程、锁定后端、切换实现或使用任何签名账号。不要把测试结果发布到公开服务。已有清单中的修复和后端决策只作为建议返回。

本分支的普通推送不触发仅匹配 `main` 推送和 PR 的 [CI](../.github/workflows/ci.yml)。GitHub 托管虚拟机的绿色状态不能确认真机。不要调用 [发布工作流](../.github/workflows/release-macos.yml)。没有仓库读取权限时直接回报在哪一步受阻，请发起人在 Grok 的 GitHub 连接中仅授权这个仓库的内容读取，勿索取令牌或 Cookie。

## 2. 先确认能否做真机测试

1. 查明设备来源，需明确是物理 Apple Silicon Mac、原生 arm64 进程、macOS 15 或更新版本。记录可核实的设备类别、芯片、系统 build 和内存，不要记录序列号。仅有 `uname -m`、云端 Mac 字样或一个参数无法证明物理条件。
2. 在本机实盘 APFS 的专用空目录工作。检查实际底层介质，排除 VM、网络目录、RAM 盘与挂载的磁盘镜像。若要测跨盘恢复，准备另一块允许写入测试数据的实体卷。不要格式化磁盘，也不要连接未获授权的设备。
3. 确认具备最新官方 Blood、Xcode 或 CLT ≥ 16.3、Python ≥ 3.9（sqlite3、zoneinfo 与时区数据）、Git、可用开发工具及 `blood pkg fetch` 所需的包访问。报告实际版本。请在受管测试机预置工具，不要更新仓库依赖或修改全局配置。不要与其他 Recolo 测试并发运行。
4. 确认有已授权的本地图形会话、鼠标键盘、中文输入法、声音和取证能力。缺少 GUI 时仍可在合格实机上跑自动项，其他项目单列。只使用合成笔记、自制非音乐测试声音或获准使用的本地素材。Hybrid 实测限用户明确提供并允许本次使用的本机 GGUF。不得下载、生成、转发或打包训练权重。没有模型则照常验证 FSRS、缺模型提示和合成基准，将真实 H 项留作 NOT RUN。

### 获取并锁定版本

在同一 Bash 会话里，先把发起人给出的完整 SHA 设置为 `PIN`（例如在 Bash 中用 `export PIN=发起人提供的40位提交号`，替换等号右侧全文）。下面命令在当前位置新建私有子目录，出错即停止本段。没有可用 SHA 就报告缺失，不能改测默认分支。已有自动检出的工作区可以只读核对并另建克隆，不要清空工作区。

```bash
set -eu
umask 077
: "${PIN:?Set PIN from the assignment first}"
BRANCH='qa/recolo-v0.5.2-round2'
QA_ROOT="$(mktemp -d "$PWD/recolo-qa.XXXXXX")"
git clone --no-tags --single-branch --branch "$BRANCH" \
  https://github.com/veritaswiki/recolo.git "$QA_ROOT/recolo"
cd "$QA_ROOT/recolo"
git rev-parse HEAD
test "$(git rev-parse HEAD)" = "$PIN"
git checkout --detach "$PIN"
test -z "$(git status --porcelain --untracked-files=all)"
git diff --exit-code 23eb6b3308a3d90e83b0b285d93e2b9fd8cedafc "$PIN" -- \
  apps pkg assets packaging workspace.blood package.lock .github/workflows
python3 -B scripts/mac-acceptance.py probe --expect "$PIN"
```

若以上任一关失败，保留命令、退出码、实际 HEAD 和脱敏报错。分支漂移时先索取新的验收指令。`probe` 只读检查，返回 0 仍需操作者确认实机来源、APFS 底层介质、工具版本和 GUI 能力。若只分配到 Linux，直接回复 **Layer C: NOT RUN (Linux Orb)**、HOLD、实际环境和需要的 Mac 条件。虚拟机、Rosetta、来源不明和非 APFS 的环境要写真实原因。不得用演练、模拟器或已有报告填充实测值。

## 3. 跑自动检查

仅在完成物理硬件与存储确认后使用 `--physical-mac`。`OUT` 必须是新目录，位于克隆的 `build/` 下。脚本将终止它自己创建的合成测试子进程。**不要手动结束其他进程**。

```bash
OUT="$PWD/build/mac-qa-$(date -u +%Y%m%dT%H%M%SZ)"
echo "$OUT"
rc=0
python3 -B scripts/mac-acceptance.py run --expect "$PIN" --physical-mac --out "$OUT" || rc=$?
echo "automatic exit=$rc"
if test -f "$OUT/run.json"; then cat "$OUT/run.json"; fi
```

- 0 表示八步自动命令和两次全量测试数量检查通过，仍待手工取证。1 表示失败或结果不全。2 表示环境或调用条件不足。缺文件、脚本中断、无法启动与本应出现却缺失的指标都须报告。失败后保留首次输出，换新 `OUT` 复测。独立且安全的项目可以继续。
- `run.json` 记录 SHA、环境摘要、UTC、各命令退出码与已生成二进制及 DMG 的 SHA-256。`auto/layer-c-report.md` 是自动执行时的快照，其中 4–7 固定为未执行。请保留原件，另填 `share/REPORT.md`。`--skip-sigkill`、`--skip-build` 和 `--dry-run` 不能用于签收。

| ID | 自动项与检查方法 | 通过依据与本地证据 |
| --- | --- | --- |
| C1 | `mac-layer-c-verify.sh` 验证工具、清单、锁定依赖、检查、lint、开发版全量测试、原生编译、`otool -L`、双次 `--smoke`。入口另跑发布版全量测试 | 用例缓存关闭，开发和发布均应 picked = executed = passed = 173，failed / skipped / refused 均为 0。零 lint、零原生编译警告。逐一确认 AppKit、CoreFoundation、CoreGraphics、CoreVideo、Foundation、QuartzCore、WebKit、AVFoundation、Accelerate。见 `auto/item1-build.log`、`auto/tests.log`、`auto/linkage.log`、`release-tests.log` |
| C2 | 发布版 `--bench-rwkv`、benchmark 与 rwkv 筛选测试，另跑 `--bench-all` | 报 single_step 和 pool48 各自 SimdF32x4 / BlasLive 的 P50、P95、checksum_diff、样本数。检查数值有限、P95 ≥ P50、两个筛选套件非空通过。参考仓库合成测试的差异界限，单步 < 1e-4、池 < 1e-3，硬件若异常或超出则保留原始输出、复测并说明。附 `auto/rwkv.log`、`auto/item2-bench.log`、`bench-all.log`。记录检索、渲染与 48 卡重排时间。不要用合成基准代替真实模型延迟 |
| C3 | 真实 APFS 上五次写入 SIGKILL，再在 16 MiB 复制途中各中断一次备份与恢复 | 每次回执都有序。已提交可以比已确认多一条，不能少。SQLite 完整性、外键、分片、清单、CRC 和重放一致。无半成品发布、无覆盖，重试哈希和记录一致。额外核对 116 个媒体文件，拒绝 7 类非法源和 15 类损坏备份。见 `auto/item3-apfs-sigkill.log`。这是进程中断，未模拟断电 |
| L | 开发和发布二进制各执行 `check-study-clock.py`，按进程设置 TZ 并真实评分、撤销 | UTC、America/Los_Angeles、Asia/Kathmandu、Asia/Shanghai 均与 zoneinfo 一致。见 `clock-dev.log` 和 `clock-release.log`。后续另测真实换日与唤醒 |
| D | 以 `0.5.2-qa2` 为测试文件名版本，`--release --opt z --lto full` 打包并运行包内冒烟。子进程排除 Apple 签名、公证变量和优化参数覆盖 | `_blood_mac_nswindow` 必须为强符号。仅 ad-hoc 签名，包内 KaTeX 资源齐全。`codesign --verify`、`shasum -a 256 -c` 和 `hdiutil verify` 成功。见 `package.log`、`checksum.log`、`image.log`。仍需挂载测试 |

## 4. 用真实窗口验收

从仓库根启动。只使用显式的 `--gui --vault`，直接双击或省略参数会打开默认个人库。不要修改数据库来制造通过结果。若自动构建未产出可运行文件，相应 GUI 项标记 NOT RUN，并保留上游失败证据。

```bash
"$OUT/auto/recolo-macos" --gui --vault "$OUT/gui" >"$OUT/gui.log" 2>&1 &
APP_PID=$!
echo "test pid=$APP_PID"
```

**建议数据**　先在空库完成首次使用，再建父牌组 QA 和两个子组 QA::A、QA::B，各至少两张新卡。加入中英混排超长标题、正反向、多个 Cloze、带答案音频、公式和需要输入的卡片。另备合成测试集，包含至少十张到期复习卡、一张即将到期卡和多页列表。可用获准的纯测试 Anki 包准备历史。缺数据时列明受影响子项。切换不同测试库前正常退出。保留已通过和失败各自的真实证据。

| ID | 操作 | 预期和取证 |
| --- | --- | --- |
| U | 分别在 520×440、800×600、1080×720 的浅色和深色下走完空库建组、加卡、学习、浏览、编辑、设置。宽屏可加 1440×900。检查键盘 Tab、⌘1–5、⌘S、⌘K、Esc，选中行 Study、窄窗预览、长文字和固定评分栏 | 记录六个组合及实际可达尺寸。关键操作无遮挡、无截断误导或死路。翻页、筛选、批量操作目标准确，删除需确认。在未保存笔记和模板时切页、切卡、关闭再取消，草稿仍在。报告每个失败任务的点击路径和截图 |
| C4 | 点卡片空区、选中文字并 ⌘C，反复用 Space、1–4、R、⌘Z、⌘K。翻面前按数字，长按快捷键，打开命令面板后在其上点击和滚动。试反向卡和多挖空 | 分别统计输入命中数。有效按键全部响应，题面无答案或答案音频泄漏，未翻面不评分，下一张不受连按影响。弹层无点击或滚动穿透、焦点丢失和合成抖动。穿透则 FAIL，提交录屏和快照回退建议 |
| C5 | 参照清单 Item 5 加入本地公式、Cloze 和转义测试文本。用保留域 `example.invalid` 作为外部引用，在授权的进程级工具里观察加载，复核本地资源。深色快速翻卡至少 10 次并切换主题 | 网络观测覆盖卡片与相关 WebKit 进程。外部请求、脚本执行和闪白次数均为 0，离线 KaTeX 和本地图片可用。仅关闭网络或抓一个瞬间不足以证明无请求。不要采集其他应用流量 |
| C6 | 使用原生拼音或双拼输入“测试 RWKV {{c1::记忆稳定性}} $R(t)$”，检查预编辑、候选框和实时预览。笔记与模板分别试 CRLF、Tab、+ Line、Join ↑、普通 ⌘V、Paste lines 和 Paste at end，保存再开 | 候选框跟随光标，无漏字或重复粘贴，撤销仅影响当前字段。普通单行粘贴保持单行，多行粘贴保留未修改的内容与原始换行。记录保存前后差异 |
| C7 | 分别试本地 MP3、AAC/M4A、WAV、FLAC、Opus 的 1.0× 和 1.5×。播放中翻面、评分、撤销、切卡，另试截断文件和指向不存在合成文件的越界引用。工作完成后静置 60 秒 | 无串音、残留或崩溃，错误有反馈。若界面无倍速入口，记录可达路径、实际倍速和缺口，1.5× 记 NOT RUN。记录进程 CPU 均值和峰值，目标均值 < 0.5%。用可用的系统跟踪工具验证 CADisplayLink 无持续唤醒，16 ms 排序和 150 ms 传输定时器停止。保留每分钟学习时钟检查。不能由 CPU 推断显示链路 |

### H · Hybrid 后台重排

1. 用 FSRS-7 先做对照。进入 Settings → Scheduling，按[本地模型约束](BYO-WEIGHTS-GGUF-SPEC.md)导入获准的 GGUF，必要时等重建结束，再选 RWKV Hybrid。禁止从互联网找模型或绕过导入门禁。保留实际成功或拒绝信息，隐藏模型路径。
2. 录制从 Study 到首卡、重排中到完成的过程。候选上限 48。排序返回时保持输入焦点、选区、题面、已显示答案、音频与计时，当前卡不能被替换。评分后检查后续卡是否仍满足牌组、到期、限额和公平性。记录端到端耗时及测量方法，不能可靠读到的后台耗时单列。
3. 反复执行翻面、评分、撤销、切组、导入合成资料、切回 FSRS。检查旧分数不回写、迟到结果不改变当前队列、重排失败可继续学。复习卡和新卡均充足时观察默认 5∶1 插卡。Again 后不足 60 秒且未展示另外两张时，有其他合格卡就不应提前重现。单卡和全体冷却的防死锁行为分开记录。

### L · 每日限额和本地学习日

1. 在 Decks → Daily limits… 将父组设为每日新卡 1、复习 1，子组有更高余额。先后从 A、B 和 All decks 进入。答 A 的新卡后，B 不能再消耗父组新卡额度。撤销后应返还。再次作答后移动卡片，原事件仍在原牌组和原学习日计费。新卡首答扣新卡，以后的有效复习、重学、提前复习扣复习额度。
2. 分别把新卡、复习设 0、恢复非零，检查暂停、已用额度和列表 / 队列一致。试负值、空白、999999 和 1000000，合法整数范围为 0–999999。空队列等待一张卡到期，检查倒计时或当地时间和自动补充。
3. 按当地时间分别观察 23:59 → 00:00 和 03:59 → 04:00。默认只在 04:00 换学习日，合格当前卡保留题面、已输入及已翻面状态。记录换区、休眠唤醒前后的 UTC 偏移、当地时间、限额、历史和下一张卡。以已知跨春季跳时和秋季重复小时的合成历史检查每条导入记录。
4. 不修改主机日期或时钟。只在获明确授权的隔离机上临时切系统时区，结束后恢复。观察不到真实边界、未获授权换区、没有历史或没有唤醒条件时，对应子项填写 NOT RUN。按进程设置 TZ 的四时区结果和模拟时间用例分栏回报。

### M · 媒体备份与恢复

正常退出测试窗口，在已使用的 `gui` 测试库里添加下列未引用文件。使用 `xb` 防止覆盖。重新用上面的命令启动该库，另在卡片中引用获准的本地测试媒体。

```bash
python3 -B - "$OUT/gui/media" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1]) / "qa-fixture"
root.mkdir(parents=True, exist_ok=False)
for name, data in [("甲/clip.bin", b"A"), ("乙/clip.bin", b"B"), ("空.bin", b""),
                   (".hidden", b"hidden"), ("嵌套/多层/probe.bin", bytes(range(256)) * 65536)]:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        stream.write(data)
PY
```

1. 在 Settings → Vault 分别取消文件夹选择器。再执行 Back up vault…，在库外新目录保存。记录开始时已保存的卡片和复习数，复制期间继续评分。后续评分只进原库。检查进度、完成提示、取消关闭和等待传输结束再退出。若传输太快，可增加合成文件后重试。
2. 保留整个未加密目录（`backup.json`、`records/`、`media/`）。用 Restore backup… 选外层目录并指定全新位置，在允许的另一块物理盘重复。未点 Open restored vault 前原库保持打开。打开新库后检查 FSRS-7、卡片、模板、事件、撤销、可播放媒体，无本机模型、个人目录或运行中的 SQLite 库被打入备份。
3. 停止测试库写入，正常退出。将 `BACKUP` 和 `RESTORED` 分别设为实际备份外层与恢复库根目录。下面的只读比较不依赖应用自己的校验结果。两次恢复分别执行，记录路径差异数、大小和摘要差异。

```bash
python3 -B - "$OUT/gui" "$BACKUP" "$RESTORED" <<'PY'
from pathlib import Path
from hashlib import sha256
import json, sys
source, backup, restored = map(Path, sys.argv[1:])
def read_media(root):
    result = {}
    media = root / "media"
    if media.is_symlink() or not media.is_dir():
        raise SystemExit("invalid media root")
    for path in media.rglob("*"):
        if path.is_symlink():
            raise SystemExit("unexpected link")
        if path.is_file():
            digest = sha256()
            with path.open("rb") as data:
                for block in iter(lambda: data.read(131072), b""):
                    digest.update(block)
            result[path.relative_to(root).as_posix()] = (path.stat().st_size, digest.hexdigest())
    return result
items = json.loads((backup / "backup.json").read_bytes())["media"]
index = {x["path"]: (x["bytes"], x["sha256"]) for x in items}
if len(index) != len(items) or len(index) < 5:
    raise SystemExit("empty, incomplete or duplicate inventory")
errors = 0
for name, root in [("source", source), ("backup", backup), ("restored", restored)]:
    actual = read_media(root)
    diff = sum(actual.get(k) != index.get(k) for k in actual.keys() | index.keys())
    print(name, "files", len(actual), "bytes", sum(v[0] for v in actual.values()), "differences", diff)
    errors += diff
sys.exit(1 if errors else 0)
PY
```

4. 只对新复制的合成备份做损坏测试，分别改一个字节、移走文件、破坏或移走索引。均应拒绝恢复，不覆盖原库、不发布残缺新库、不静默降级到旧格式。对完整原件重试应成功。另验证原有 Export data… / Restore data only… 路径并说明其只含媒体引用。不要在复制过程中修改媒体，不要用暂存目录恢复。

### D · 测试 DMG

仅在自动打包、签名校验和镜像验证都成功后操作。关闭之前启动的应用。使用测试包本身，避免仓库目录下的同名资源掩盖打包遗漏。禁止安装到 Applications、关闭 Gatekeeper 或修改隔离属性。

```bash
DMG="$OUT/package/Recolo-0.5.2-qa2-arm64.dmg"
mkdir "$OUT/mount"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$OUT/mount" "$DMG"
codesign --verify --deep --strict "$OUT/mount/Recolo.app"
test -s "$OUT/mount/Recolo.app/Contents/Resources/katex/katex.min.js"
(cd "$OUT" && open -n "$OUT/mount/Recolo.app" --args --gui --vault "$OUT/gui-dmg")
```

核实进程实际来自该挂载包，使用新库完成建卡、离线公式、复习和正常退出。失败也要在关闭该测试进程后卸载本次挂载。若系统安全策略阻拦，记录原始提示，禁止绕过。请在原会话单独执行以下收尾命令。

```bash
hdiutil detach "$OUT/mount"
git rev-parse HEAD
git status --porcelain --untracked-files=all
test "$(git rev-parse HEAD)" = "$PIN"
test -z "$(git status --porcelain --untracked-files=all)"
```

## 5. 怎样回传

1. 写入 `"$OUT/share/REPORT.md"`，将 `@DECISION@` 替换为 GO、HOLD 或 NO-GO 并保留加粗格式，逐行填写 [12 项模板](MAC-ACCEPTANCE-RESULT.md)。缺条件就写 NOT RUN 和具体原因。无法运行脚本时，直接在聊天里按模板回复已有信息。不要交空表或只给一句“全部通过”。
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
| GO | 指定提交可核实，12 项全部通过、证据充分、无 P0 / P1，建议进入人工合并评审。没有发布授权 |

严重性按影响区分。P0 为数据丢失、隐私泄漏或不可恢复损坏。P1 为构建、主要学习与恢复流程被阻断，或产生错误数据。P2 为有可行绕行方式的功能或体验缺陷。P3 为轻微视觉或文案问题。先保留首次失败，再用独立新目录复测，报告失败次数 / 总次数，不以重跑覆盖历史。

**聊天回复顺序**　首行写 `GO / HOLD / NO-GO｜完整 SHA｜PASS n / FAIL n / NOT RUN n`。随后给真机依据、最重要风险、12 项表格、后端性能表、缺陷、未测条件和下一步，最后附 `evidence.zip` 与哈希。无真机时首行写 HOLD，明确 Layer C 未执行，说明仓库是否可读、实际 OS / 架构、设备缺口和已完成的只读核对。不能把 Linux 回归或已有的验收报告当成本次实测。
