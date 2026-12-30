# Recolo 私有云端版

用站点所有者的账号登录 Codex Sites，即可在电脑或手机浏览器里复习。站点地址由所有者保管。仓库不保存个人站点地址、身份信息或部署凭据。

## 第一次使用

打开站点后会创建一个空的私人学习库。可以直接新建卡组，或者选择「载入示例学习库」，试用含公式、语音、填空和复习历史的 19 张示例卡。示例只允许载入空白学习库。如果已有自己的卡片，可以在设置中恢复完整备份或导入 Anki 卡包。

同一站点、同一账号的设备共享学习库。切回网页时会检查其他设备的更新，打开的前台页面每 30 秒检查一次。同一浏览器的其他标签页在保存后会收到通知。如果另一页先修改了正在编辑的内容，复制保留的草稿，重新打开该笔记后合并改动。复习记录有版本检查，重复提交同一个评分只生效一次。

## 在本地与云端之间迁移

本地目录和云端学习库彼此独立。登录不会上传或同步电脑上的文件。

1. 在源端的「设置 → 导入、导出与备份」选择「下载完整备份」。如果本机使用 RWKV，先切换到 FSRS-7 再备份。
2. 先备份目标端已有的学习库。在目标端选择「从备份恢复」，选取 `.tar.gz` 文件。**恢复会替换目标端的卡片、历史及媒体。** 校验失败或恢复期间出现并发写入时，服务保留当前学习库。
3. 打开卡组、学习统计与一张含附件的卡片，核对卡片总数、历史和声音。备份文件本身未加密，请妥善保管。

完整备份使用原生的 `recolo.full` v1 索引和 schema 2 快照，保留复习记录和撤销记录。云端导出只包含恢复需要的记录和媒体，独立的卡组 Markdown 阅读副本可用原生版导出。界面偏好保留目标端的设置。

在浏览器中重置卡片后，这些卡片之前的复习不再计入统计或每日限额。完整备份保留撤销记录，Anki 卡包只导出仍有效的复习。重置前如需保留可恢复的原进度，请先下载完整备份。

需要把部分卡组合入现有库时使用 Anki 包。云端支持常用的 `collection.anki2`、`collection.anki21` 和带长度信息的 Zstandard `collection.anki21b`，导入按笔记 GUID 去重并回放复习历史。导出写入兼容格式 `collection.anki2`。特殊模板、插件、调度器状态或不支持的卡包可以先在本地原生版处理。

如果 Anki 复习卡没有评分日志，但保留了正数的复习次数和间隔，云端会按原间隔估算记忆状态，从导入时刻起计算下次到期时间，间隔上限为 36,500 天。导入不会为这些卡片补写评分记录。需要精确迁移 Recolo 学习进度时，请使用完整备份。

## 运行边界

| 项目 | 云端行为 |
| --- | --- |
| 运行方式 | 复用 [Web 前端](../apps/web/public)，[Worker](../apps/cloud/src/worker.mjs) 实现浏览器 RPC。原生 Blood 核心继续用于桌面和本地 Web |
| 调度 | 使用原生预设的 34 个 FSRS-7 权重、双稳定性和保留率求解。浮点精度与原生实现略有差异。参数优化最多处理 5,000 条复习记录。GGUF 与 Hybrid RWKV 请使用本地版 |
| 数据 | D1 按站点用户 ID 隔离。每个库的 JSON 记录上限为 4 MiB，压缩后上限为 1,600 KiB。达到上限的写入会被拒绝 |
| 媒体 | 私有 R2 对象最多 40 个，合计 10 MiB。完整备份解压后的 tar 上限 16 MiB |
| Anki | 单次导入最多 1,500 条笔记、3,000 张卡、6,000 次复习。卡包和解压数据也受容量限制 |
| 时间 | 默认由浏览器传递当前时区偏移，按学习日换日。不同地区或夏令时可能影响时间显示 |
| 隐私 | 保持站点仅所有者可访问。只有经过 Sites 认证的用户能访问学习库。服务访问凭据不代表用户身份。部署不包含本机学习库、媒体目录或模型 |

## 在本机复测

需要 Node.js 22.14 或以上、Blood 0.0.26 及[原生构建依赖](WEB.md)。从仓库根目录执行以下命令。

```sh
scripts/fetch-locked.sh
mkdir -p build
blood --frozen build recolo.app.main --release -o ./build/recolo-linux
export RECOLO_BIN="$PWD/build/recolo-linux"
npm --prefix apps/cloud ci
npm --prefix apps/cloud run seed
npm --prefix apps/cloud run build
npm --prefix apps/cloud test
npm --prefix apps/cloud start
```

`seed` 在全新临时目录运行原生示例生成器，仅导出内置数据。启动命令使用本地 workerd、临时 D1 和 R2，绑定回环地址并模拟测试用户。退出后数据清空。开发测试入口不随站点发布。

在装有 [Playwright 依赖](WEB.md#开发验证)的环境中可直接运行浏览器回归。脚本自动为每个浏览器启动独立的测试环境。

```sh
python3 -B scripts/test-web-e2e.py --cloud --engines chromium,webkit \
  --screenshots-dir ./build/cloud-qa --json-out ./build/cloud-qa/results.json
```

## 维护站点

站点源码仓库与本仓库分开。发布前先验证上面的测试，使用 Sites 工作流打开已注册的私有 Worker 源码目录。在本仓库运行 `node apps/cloud/stage.mjs "$SITE_CHECKOUT"`，只复制构建所需文件、内置示例、前端资源和迁移脚本。检查待发布的文件，保留目标站点原有的项目 ID。

在目标目录的 `apps/cloud` 安装锁定依赖。从目标目录根部运行 `node apps/cloud/build.mjs` 生成 `dist/server/index.js`。Sites 发布工作流将数据库迁移与 Worker 一起打包，绑定 `DB` 和 `BUCKET`。已应用的 SQL 迁移保持不变，后续变更追加新文件。确认仅所有者可访问后发布，核对 `/api/health` 返回的版本。GitHub CI 仅构建和测试，不会自动发布站点。
