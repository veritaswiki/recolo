# Recolo 的 Mac 更新与签名

## 安装和使用

1. 打开[正式版本下载页](https://github.com/veritaswiki/recolo/releases/latest)，选择 Apple Silicon 的 DMG 和同名的 `.sha256`。用终端进入下载目录，例如 v0.5.3 可运行 `shasum -a 256 -c Recolo-0.5.3-arm64.dmg.sha256`。应显示 `OK`。来源或校验值有问题时停止安装。
2. 退出旧版，保留学习库。打开磁盘镜像，把 Recolo 拖入“应用程序”，从那里重新打开。从 v0.5.2 和更老版本升级需手动完成这一步。先做一份独立的完整备份。
3. **v0.5.3 只有临时应用签名，尚未通过 Apple 公证。** 如果系统拦截，确认文件可信并尝试打开一次，再前往 **系统设置 → 隐私与安全性 → 仍要打开**。仅对这份应用放行。受管理设备可能需要管理员协助。请勿关闭 Gatekeeper 或清空隔离属性。参阅 [Apple 的安全提示说明](https://support.apple.com/zh-cn/102445)。
4. 从 v0.5.3 起，已安装的 Mac 应用通过 Sparkle 默认约每 24 小时检查一次 GitHub 的最新正式版。应用退出时没有常驻检查服务。可用 **Recolo → 检查更新…**、⌘K 搜索“检查更新”，或在 **设置 → 外观与语言 → 软件更新** 操作。自动检查可关闭，手动检查仍可用。这个偏好跟随当前 macOS 用户，适用于该用户的所有学习库。
5. 确认安装前先保存编辑、完成答题或等待文件传输。安装如被推迟，完成当前工作后选择 **安装更新并重新启动**。只读镜像或 macOS 隔离运行路径内不能原地更新。打开的应用来自磁盘镜像时，请移到“应用程序”后退出并重新打开。如果更新失败，保留原学习库，回到下载页重新校验完整安装包。

检查会访问 GitHub Releases 及其 HTTPS 文件分发域名。对方可见常规网络请求信息，例如 IP 地址和客户端标识。系统资料上报与静默安装均关闭。检查不会发送卡片、学习历史、媒体或模型。命令行、冒烟测试、Linux 和松散的开发二进制不启动更新器。卡片渲染仍使用本地资源。

## 哪种签名能解决系统放行

| 机制 | 作用 | v0.5.3 |
| --- | --- | --- |
| SHA-256 | 复核下载的字节是否与发布页一致 | 已提供 |
| Sparkle Ed25519 | 应用用内置公钥校验清单和安装包，解包前检查签名，拒绝错误的应用标识 | 已启用 |
| Apple Developer ID Application 和公证 | 让 Gatekeeper 验证开发者身份和 Apple 公证结果 | 待开发者账号就绪 |

应用内更新不能保证系统不再提示。正常分发需用 Developer ID 签名、启用 Hardened Runtime、提交 Apple 公证并装订票据。完成后仍可能出现首次打开确认或组织的管理限制。

## 发布者的一次性配置

**先备份更新私钥。** 仅在有权管理仓库的可信环境里操作。保留与 `packaging/macos/Info.plist.in` 中 `SUPublicEDKey` 对应的原始 Sparkle 私钥，将离线备份存入受控的加密保管库。私钥文件是 Base64 编码的 32 字节 Ed25519 种子。严禁提交进 Git、放入 Actions 的普通变量或输入框、贴入聊天或日志。GitHub Actions 的 Secret 也不能用于找回私钥。

用 Python 3.12 的虚拟环境准备签名工具（支持 macOS arm64 和 Linux x86_64）。

```sh
python3.12 -m venv .venv-release
. .venv-release/bin/activate
python3 -m pip install --require-hashes --only-binary=:all: --no-deps -r scripts/update-requirements.txt
python3 -B scripts/test-update-feed.py
```

在已通过 GitHub CLI 登录且具备仓库 Actions Secrets 管理权限的终端上运行下列命令。文件放在仓库外，仅所有者可读。脚本先校验公私钥是否匹配，再写入 `SPARKLE_PRIVATE_KEY`。它会更新对应 Secret。

```sh
scripts/configure-release-signing.sh sparkle "$HOME/.recolo-signing/recolo-sparkle.ed25519"
```

更换 Apple 签名时保留同一把 Sparkle 密钥。随意重生成会导致既有客户端无法信任下一个版本。本项目强制签名清单，丢失密钥时不能假定安装了旧版的用户还能继续自动更新。参考 [Sparkle 发布说明](https://sparkle-project.org/documentation/publishing/)和[密钥轮换条件](https://sparkle-project.org/documentation/)。

### Apple 账号就绪后

1. 由账号持有人核对 [Apple Developer 会员状态](https://developer.apple.com/account/)。如果尚未加入，[申请加入 Apple Developer Program](https://developer.apple.com/programs/enroll/)，由本人完成身份核验、协议和付费或减免手续。免费 Personal Team 无法签发此类分发证书。
2. 在有权限的 Mac 上按 [Apple Developer ID 指引](https://developer.apple.com/developer-id/)创建 **Developer ID Application** 证书。可在 Xcode → Settings → Accounts 选团队，在 Manage Certificates 中创建。使用钥匙串访问的“我的证书”将该证书连同对应私钥导出为带强密码的 `.p12`，保存到仓库之外。用 `security find-identity -v -p codesigning` 核对完整身份和 Team ID。
3. 在 [Apple 账户](https://account.apple.com/)启用双重认证并为公证生成[应用专用密码](https://support.apple.com/zh-cn/102654)。在私人 Mac 的终端运行下列命令，按提示输入完整签名身份、P12 导出密码、账户邮箱和应用专用密码。不要输入 Apple 账户登录密码、验证码，也不要向他人发送私钥。

   ```sh
   scripts/configure-release-signing.sh apple "$HOME/.recolo-signing/DeveloperID.p12"
   ```

4. 脚本核对证书、团队和公证访问权限，经 GitHub CLI 写入 `APPLE_DEVELOPER_ID`、`APPLE_TEAM_ID`、`APPLE_ID`、`APPLE_APP_PASSWORD`、`APPLE_CERT_PASSWORD`、`APPLE_CERT_P12_BASE64`。若中途失败，修复权限后重跑。六项全空允许临时签名，仅部分配置时发布任务会停止。限制可修改工作流和推送版本标签的人员，避免向不受信任的代码提供 Secrets。
5. 用下一版本号手动跑一次 **Release macOS**，保留两个发布输入框为空。确认应用内组件、框架、应用及 DMG 均已签名，`notarytool` 接受本次镜像，`stapler validate` 和 `spctl` 均成功，下载产物中的 `notarized.txt` 为 `1`。再发布新版本，保留 v0.5.3 供存量用户核对。

## 发布流程

工作流在**所选分支或标签对应的提交**上运行。后续版本要包含本分支的工作流、更新代码、签名公钥与脚本。正式版本使用递增的三段数字。若有版本说明，放在 `docs/releases/vX.Y.Z.md`。

- **正常发版**　已配置更新私钥时，从已检查的提交推送新的 `vX.Y.Z` 标签。工作流运行默认和发布测试、官方 Sparkle 签名交叉验证、只读挂载和原生菜单测试。通过后，使用隔离的发布作业签署实际 DMG 和清单，核对 GitHub 草稿的三个文件及其摘要，再设为 Latest。未配置更新私钥时，标签流程只会建立草稿。勿手动把缺少签名清单的草稿设为 Latest。
- **离线持钥发布**　适合没有写 Secrets 权限、仍有发布权限的维护者。从 `release/vX.Y.Z` 分支手动执行工作流，仅传 `version` 和可选的 `macos`。确认来源、完整提交、运行 ID、测试和签名状态。下载该次工作流产物到专用空目录，逐项检查。此时尚未打标签。用相同的提交和以下方式签名并发布。

```sh
# 先将 VERSION、RUN_ID、OUT、KEY、NOTES 指向审核过的版本、构建、下载目录、密钥和纯文本说明
DMG="$OUT/Recolo-$VERSION-arm64.dmg"
python3 -B scripts/update_feed.py sign "$VERSION" "$DMG" --summary "$NOTES" < "$KEY"
python3 -B scripts/update_feed.py verify "$VERSION" "$DMG"
gh workflow run release-macos.yml -R veritaswiki/recolo --ref "release/v$VERSION" \
  -f version="$VERSION" -f candidate_run="$RUN_ID" \
  -f signed_feed="$(base64 < "$OUT/appcast.xml" | tr -d '\n')"
```

`signed_feed` 仅为已签名的**公开 XML 文件**。发布任务核对原构建出自当前仓库、同一分支和提交，下载同一份产物并用公钥重新验证。验证通过才会创建带注释的标签和 GitHub Release。没有签名私钥进入这条发布请求。任一环节失败时先检查草稿、远端标签和工作流日志，不覆盖既有版本。

发布后用干净目录下载 [Latest 清单](https://github.com/veritaswiki/recolo/releases/latest/download/appcast.xml)及其指向的 DMG 和校验文件，重新运行 `verify`。在隔离的 Mac 上用上一版应用检查、安装并重启，检查版本、设置和临时学习库。真实跨版本重启需已有支持 Sparkle 的旧版，首次引入更新器时记录为待验证。
