#!/usr/bin/env bash
# Publish immutable bytes. A branch promotion uses an already tested artifact
# from this exact commit. Never rebuild a DMG after its signature was made.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == veritaswiki/recolo ]]
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
dir=build/release
tag=v$VERSION
dmg="$dir/Recolo-$VERSION-arm64.dmg"
feed="$dir/appcast.xml"
notes="$RUNNER_TEMP/notes.md"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
artifacts=("$dmg" "$dmg.sha256")
python3 -B - "$VERSION" "$dmg" <<'PY'
import pathlib, sys
sys.path.insert(0, "scripts")
from update_feed import check_archive
check_archive(pathlib.Path(sys.argv[2]), sys.argv[1])
PY
if [[ -e $feed ]]; then
  python3 -B scripts/update_feed.py verify "$VERSION" "$dmg"
  artifacts+=("$feed")
else
  [[ $GITHUB_EVENT_NAME == push ]]
fi

{
  echo "## Recolo $tag · macOS 15+ · Apple Silicon"
  echo
  case $(cat "$dir/notarized.txt") in
    1) echo '**已使用 Developer ID Application 签名并通过 Apple 公证。** Apple notarized.' ;;
    0) cat <<'EOF'
**首次打开可能需要手动放行。** 这版应用采用临时签名（ad hoc），尚无 Apple Developer ID 签名和公证。请先核对下载来源和校验值，确认可信后再打开。如 macOS 拦截，先尝试打开一次，再前往 **系统设置 → 隐私与安全性 → 仍要打开**。请保留系统安全保护。后续更新也可能触发系统提示。

**First launch may require approval.** Ad hoc signed, not Apple notarized. Verify the download first. If blocked, use **System Settings → Privacy & Security → Open Anyway** for Recolo only.
EOF
       ;;
    *) echo "Invalid notarization record" >&2; exit 1 ;;
  esac
  echo
  if [[ -f "docs/releases/$tag.md" ]]; then
    cat "docs/releases/$tag.md"
    echo
  fi
  echo "### 安装与更新 · Install and update"
  echo
  echo "1. 下载 [$(basename "$dmg")](https://github.com/$GITHUB_REPOSITORY/releases/download/$tag/$(basename "$dmg")) 和同名的 \`.sha256\` 文件。"
  echo "2. 在下载目录运行 \`shasum -a 256 -c $(basename "$dmg").sha256\`。显示 \`OK\` 后退出旧版，把 Recolo 拖入“应用程序”，从那里打开。保留学习库和备份。"
  cat <<'EOF'
3. 从 v0.5.2 或更早版本升级需要手动安装这一次。从 v0.5.3 开始，在 **Recolo → 检查更新…** 手动检查，或在 **设置 → 外观与语言 → 软件更新** 管理每日检查。收到新版本通知后，由你决定何时安装并重启。安装包与更新清单使用单独的 Sparkle Ed25519 签名。

Drag Recolo to Applications and launch it there. Upgrading from v0.5.2 or earlier requires this manual install. Starting with v0.5.3, use **Recolo → Check for Updates…** or manage daily checks under **Settings → Display**. You choose when to install. The app reads `appcast.xml` automatically.
EOF
  echo
  echo "SHA-256 · \`$(cut -d' ' -f1 "$dmg.sha256")\`"
  echo
  echo "[Build and tests](https://github.com/$GITHUB_REPOSITORY/actions/runs/$RUN_ID) · [Source](https://github.com/$GITHUB_REPOSITORY/tree/$GITHUB_SHA)"
} > "$notes"

latest=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
[[ $(printf '%s\n' "$tag" "$latest" | sort -V | tail -1) == "$tag" && "$latest" != "$tag" ]] || {
  echo "Refusing to replace an existing or newer stable release." >&2
  exit 1
}
if [[ $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
  [[ $GITHUB_REF == "refs/heads/release/$tag" && -s "$feed" ]]
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    tag -a "$tag" "$GITHUB_SHA" -m "Recolo $tag for Apple Silicon"
  git push origin "refs/tags/$tag"
else
  [[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == "refs/tags/$tag" ]]
fi
gh release create "$tag" "${artifacts[@]}" --draft --verify-tag --target "$GITHUB_SHA" \
  --title "Recolo $tag" --notes-file "$notes"
if [[ ! -s $feed ]]; then
  echo "Release $tag remains a draft until a signed feed is supplied." >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

# Refuse to publish if GitHub received different bytes or an unexpected asset.
id=$(gh release view "$tag" --json apiUrl,isDraft --jq 'select(.isDraft) | .apiUrl | split("/") | last')
[[ $id =~ ^[0-9]+$ ]]
gh api "repos/$GITHUB_REPOSITORY/releases/$id" > "$RUNNER_TEMP/draft.json"
jq -e '.draft == true and .prerelease == false and (.assets | length == 3)' "$RUNNER_TEMP/draft.json"
for file in "${artifacts[@]}"; do
  digest="sha256:$(sha256sum "$file" | cut -d' ' -f1)"
  jq -e --arg name "$(basename "$file")" --arg digest "$digest" \
    'any(.assets[]; .name == $name and .digest == $digest and .state == "uploaded")' "$RUNNER_TEMP/draft.json"
done
gh release edit "$tag" --draft=false --latest
echo "Published [$tag](https://github.com/$GITHUB_REPOSITORY/releases/tag/$tag)" >> "$GITHUB_STEP_SUMMARY"
