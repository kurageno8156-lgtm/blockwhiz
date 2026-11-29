#!/usr/bin/env bash
# ============================================================
# BlockWhiz Linux インストーラ（初心者向け）
#
# 使い方:
#   curl -fLO https://raw.githubusercontent.com/kurageno8156-lgtm/blockwhiz/main/scripts/install-blockwhiz-linux.sh
#   bash install-blockwhiz-linux.sh [オプション]
#
# オプション:
#   --version X.Y.Z   バージョン指定（省略時: 最新リリースを自動取得、失敗時 1.8.0）
#   --tarball         ポータブル版 tar.gz を ~/BlockWhiz に展開（既定）
#   --appimage        AppImage を ~/Applications/BlockWhiz.AppImage に配置
#   --deb             .deb をダウンロードし sudo でインストール（x64 のみ）
#   --yes             deb インストール時の確認プロンプトを省略
#   --help            このヘルプを表示
#
# 特徴:
#   - Ubuntu 22.04+ / Debian 12+ / Fedora 40+ を想定
#   - OS と CPU アーキテクチャ（x64 / ARM64）を自動判定
#   - 公式 GitHub Release からのみダウンロード
#   - SHA256 を検証し、不一致なら一切実行しない
#   - sudo が必要な場合は実行内容を明示してから確認を求める
# ============================================================
set -euo pipefail

REPO="kurageno8156-lgtm/blockwhiz"
API="https://api.github.com/repos/${REPO}/releases/latest"
MODE="tarball"
VERSION=""
ASSUME_YES=0

usage() { sed -n '2,20p' "$0"; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version)  VERSION="$2"; shift 2 ;;
    --tarball)  MODE="tarball"; shift ;;
    --appimage) MODE="appimage"; shift ;;
    --deb)      MODE="deb"; shift ;;
    --yes)      ASSUME_YES=1; shift ;;
    -h|--help)  usage 0 ;;
    *) echo "ERROR: 不明なオプション: $1" >&2; usage 1 ;;
  esac
done

# --- OS / アーキテクチャ判定 ---
OS_NAME="$(uname -s)"
if [ "$OS_NAME" != "Linux" ]; then
  echo "ERROR: このスクリプトは Linux 専用です（検出: ${OS_NAME}）。" >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64|amd64)          ARCH="x64" ;;
  aarch64|arm64)         ARCH="arm64" ;;
  *) echo "ERROR: 未対応の CPU アーキテクチャです: $(uname -m)（x64 / ARM64 のみ対応）" >&2; exit 1 ;;
esac
echo "==> 検出: Linux / ${ARCH}"

# --- バージョン決定 ---
if [ -z "$VERSION" ]; then
  VERSION="$(curl -fsSL "$API" 2>/dev/null | grep -o '"tag_name": *"v[^"]*"' | head -1 | grep -o 'v[0-9][^"]*' | tr -d 'v' || true)"
fi
[ -n "$VERSION" ] || VERSION="1.8.0"
echo "==> BlockWhiz バージョン: ${VERSION}"

BASE="https://github.com/${REPO}/releases/download/v${VERSION}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# --- ダウンロード + SHA256 検証 ---
# 使い方: fetch_asset <ファイル名> → $WORK/<ファイル名> に検証済みで保存
download_and_verify() {
  local file="$1"
  echo "==> ダウンロード: ${file}"
  curl -fL --progress-bar -o "${WORK}/${file}" "${BASE}/${file}"
  echo "==> SHA256 を検証中..."
  if ! (cd "$WORK" && curl -fsSL -o "${file}.sha256" "${BASE}/${file}.sha256" \
        && grep -q " ${file}\$" "${file}.sha256" \
        && sha256sum -c "${file}.sha256" >/dev/null); then
    echo "ERROR: SHA256 検証に失敗しました。ファイルは実行しません。" >&2
    exit 1
  fi
  echo "    OK: チェックサム一致"
}

case "$MODE" in
  tarball)
    ASSET="BlockWhiz-${VERSION}-linux-${ARCH}.tar.gz"
    download_and_verify "$ASSET"
    DEST="$HOME/BlockWhiz"
    echo "==> ${DEST} に展開します"
    mkdir -p "$DEST"
    tar -xzf "${WORK}/${ASSET}" -C "$DEST" --strip-components=1
    chmod +x "${DEST}/start.sh"
    echo ""
    echo "インストール完了。起動するには:"
    echo "  cd ${DEST} && ./start.sh"
    echo "ブラウザで http://localhost:3000 を開いてください。"
    echo "（任意）アプリケーションメニューへの登録: ./start.sh --install"
    ;;
  appimage)
    ASSET="BlockWhiz-${VERSION}-linux-${ARCH}.AppImage"
    download_and_verify "$ASSET"
    mkdir -p "$HOME/Applications"
    DEST="$HOME/Applications/BlockWhiz.AppImage"
    mv "${WORK}/${ASSET}" "$DEST"
    chmod +x "$DEST"
    echo ""
    echo "インストール完了: ${DEST}"
    echo "起動するには: ${DEST}"
    echo "（任意）デスクトップエントリを作成する場合はファイルを右クリック →「許可を出す」後に実行してください。"
    ;;
  deb)
    if [ "$ARCH" != "x64" ]; then
      echo "ERROR: .deb パッケージは x64 のみ提供されています（検出: ${ARCH}）。--appimage または --tarball を使用してください。" >&2
      exit 1
    fi
    if ! command -v apt >/dev/null 2>&1; then
      echo "ERROR: このシステムでは apt が見つかりません（.deb は Debian/Ubuntu 系向けです）。" >&2
      echo "       Fedora 等では --appimage または --tarball を使用してください。" >&2
      exit 1
    fi
    ASSET="BlockWhiz-${VERSION}-linux-x64.deb"
    download_and_verify "$ASSET"
    DEB_PATH="${WORK}/${ASSET}"
    echo ""
    echo "これから以下を実行します（deb パッケージのインストール）:"
    echo "  sudo apt install ${DEB_PATH}"
    echo "  ※ 依存パッケージ（libgtk-3-0, libnss3 等）が必要に応じて導入されます"
    if [ "$ASSUME_YES" -ne 1 ]; then
      read -r -p "実行しますか？ [y/N] " ans
      [ "$ans" = "y" ] || [ "$ans" = "Y" ] || { echo "キャンセルしました。"; exit 0; }
    fi
    # deb は一時ディレクトリにあるため、確認後にコピーしてからインストール
    FINAL_DEB="${HOME}/Downloads/${ASSET}"
    mkdir -p "$HOME/Downloads"
    cp "$DEB_PATH" "$FINAL_DEB"
    sudo apt install -y "$FINAL_DEB"
    echo ""
    echo "インストール完了。アプリケーションメニューから BlockWhiz を起動できます。"
    ;;
esac
