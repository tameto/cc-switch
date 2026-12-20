#!/bin/bash
# BLUEISH 版 CC Switch をこの Mac に入れる（または新しい版に入れ替える）。
#
#   使い方: bash install.sh <リリースの tag>
#   例:     bash install.sh app-20261220-1
#
# - 非公開 repo（既定 tameto/cc-switch-status）のリリースからアプリの zip を gh で取り、sha256 を照らしてから入れる。
# - 公式版の CC Switch が動いていれば終了させる（データ ~/.cc-switch を共有するため、同時に動かさない）。
#   公式版のアプリは消さない。
# - 前の BLUEISH 版はごみ箱へ移す（消さない）。
# - ~/.cc-switch/blueish.json が無ければ、共有先だけを書いた設定を置く。あれば触らない。
# - ログイン（キーチェーンのトークン）は移さない。アカウントはこの Mac でログインした分が出る。
set -euo pipefail

TAG="${1:-}"
REPO="${BLUEISH_STATUS_REPO:-tameto/cc-switch-status}"
APP_NAME="CC Switch BLUEISH.app"
DEST="/Applications/${APP_NAME}"
ZIP="cc-switch-blueish-macos-arm64.zip"

say() { printf '[cc-switch-blueish] %s\n' "$*"; }
fail() { printf '[cc-switch-blueish] 止まりました: %s\n' "$*" >&2; exit 1; }

[ -n "${TAG}" ] || fail "リリースの tag を渡してください（例: bash install.sh app-20261220-1）"
[ "$(uname -s)" = "Darwin" ] || fail "macOS 用です"
[ "$(uname -m)" = "arm64" ] || fail "Apple シリコン（arm64）用です。この Mac は $(uname -m)"

GH="$(command -v gh || true)"
for candidate in /opt/homebrew/bin/gh /usr/local/bin/gh; do
  [ -n "${GH}" ] && break
  [ -x "${candidate}" ] && GH="${candidate}"
done
[ -n "${GH}" ] || fail "gh がありません。brew install gh のあと gh auth login をしてください"
"${GH}" api "repos/${REPO}" --jq .full_name >/dev/null 2>&1 \
  || fail "gh で ${REPO} を読めません。gh auth login（${REPO} を読めるアカウント）をしてください"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/cc-switch-blueish.XXXXXX")"
say "リリース ${TAG} を取得します（${REPO}）"
"${GH}" release download "${TAG}" -R "${REPO}" -p "${ZIP}" -p "${ZIP}.sha256" -D "${WORK}" \
  || fail "リリース ${TAG} を取得できません"
(cd "${WORK}" && shasum -a 256 -c "${ZIP}.sha256" >/dev/null) || fail "sha256 が合いません"
ditto -x -k "${WORK}/${ZIP}" "${WORK}/unpacked" || fail "zip を開けません"
[ -d "${WORK}/unpacked/${APP_NAME}" ] || fail "zip の中に ${APP_NAME} がありません"
codesign --verify --deep "${WORK}/unpacked/${APP_NAME}" 2>/dev/null || fail "アプリの署名の検査が通りません"

# 公式版・前の BLUEISH 版を終わらせる（データを共有するため）
for running in "CC Switch" "CC Switch BLUEISH"; do
  if pgrep -f "/${running}.app/Contents/MacOS/" >/dev/null 2>&1; then
    say "${running} を終了します"
    osascript -e "tell application \"${running}\" to quit" >/dev/null 2>&1 || true
    for _ in $(seq 1 20); do
      pgrep -f "/${running}.app/Contents/MacOS/" >/dev/null 2>&1 || break
      sleep 0.5
    done
    pgrep -f "/${running}.app/Contents/MacOS/" >/dev/null 2>&1 \
      && fail "${running} が終わりません。メニューから終了してから流し直してください"
  fi
done

if [ -d "${DEST}" ]; then
  OLD="${HOME}/.Trash/${APP_NAME%.app} $(date +%Y%m%d-%H%M%S).app"
  say "前の版をごみ箱へ移します: ${OLD}"
  mv "${DEST}" "${OLD}"
fi
ditto "${WORK}/unpacked/${APP_NAME}" "${DEST}"

mkdir -p "${HOME}/.cc-switch"
if [ ! -f "${HOME}/.cc-switch/blueish.json" ]; then
  printf '{\n  "statusRepo": "%s"\n}\n' "${REPO}" > "${HOME}/.cc-switch/blueish.json"
  say "設定を置きました: ~/.cc-switch/blueish.json（共有先 ${REPO}）"
fi

PC_NAME="$(cat "${HOME}/.claude/blueish-pc" 2>/dev/null || scutil --get ComputerName 2>/dev/null || hostname)"
open "${DEST}"
say "入れました: ${DEST}（tag ${TAG}・PC 名 ${PC_NAME}）"
say "公式版の CC Switch は消していません。ログイン時に起動する設定なら、システム設定 > 一般 > ログイン項目 で外してください"
