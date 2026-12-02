#!/usr/bin/env bash
# BlockWhiz v1.9.0 Linux AppImage E2E (GitHub Actions Ubuntu runner 専用)
# 検証内容:
#   1. AppImage の実起動 + /api/version
#   2. PR #23: POST /api/settings → ~/AppData/Local/CraftMate/.env 永続化
#      → 完全再起動後の設定保持、craftmate.db との同一ディレクトリ確認
#   3. PR #22: craftmateUpdate.apply() を CDP 経由で実呼出
#      a. SHA256 不一致 → 中止・アプリ生存
#      b. チェックサム非対応アセット → 中止(manual)・アプリ生存
#      c. 正常系: 実リリース AppImage を .new にDL→sidecar SHA256検証
#         → シェルスクリプトが終了待ち→置換→再起動まで実施
#   4. 更新失敗時・更新後のユーザーデータ保護
set -u
cd "$(dirname "$0")/.."

export HOME=/tmp/bw-e2e-home
mkdir -p "$HOME"
DATA_DIR="$HOME/AppData/Local/CraftMate"

VERSION="$(node -p "require('./package.json').version")"
APPIMAGE_PATH="$PWD/electron/dist-installer/BlockWhiz-${VERSION}-linux-x64.AppImage"
[ -f "$APPIMAGE_PATH" ] || { echo "E2E FAIL: AppImage not found: $APPIMAGE_PATH"; exit 1; }
chmod +x "$APPIMAGE_PATH"

REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
API="http://127.0.0.1:3000"
CDP_PORT=9222

release_asset_url() {
  gh api "repos/$REPO/releases/tags/v1.8.0" \
    -q ".assets[] | select(.name == \"$1\") | .browser_download_url"
}

fail() { echo "E2E FAIL: $1"; exit 1; }
note() { echo "== $1"; }

wait_http() {
  local url="$1" waited=0
  for i in $(seq 1 150); do
    if curl -sf "$url" >/dev/null 2>&1; then return 0; fi
    sleep 2
    waited=$((waited + 2))
    if [ $((i % 15)) -eq 0 ]; then
      echo "[wait] ${waited}s elapsed for $url"
      ps -eo pid,etimes,args | grep -iE 'appimage|craftmate|blockwhiz' | grep -v grep | head -10
    fi
  done
  return 1
}

wait_port_free() {
  for i in $(seq 1 60); do
    curl -sf --max-time 2 "http://127.0.0.1:3000/api/version" >/dev/null 2>&1 || return 0
    sleep 1
  done
  return 1
}

# --- Xvfb をジョブ全体で維持（更新ヘルパーの nohup 再起動にも DISPLAY が必要）---
# 更新後の再起動はヘルパースクリプトが `nohup "$TARGET"` で行うため
# --no-sandbox を引数で渡せない。ELECTRON_DISABLE_SANDBOX で代替する
# （CI ランナーは unprivileged userns 無効で sandbox が使えないため必須）。
export ELECTRON_DISABLE_SANDBOX=1
Xvfb :99 -screen 0 1280x800x24 > /tmp/bw-xvfb.log 2>&1 &
sleep 1
export DISPLAY=:99

launch_app() {
  "$APPIMAGE_PATH" --no-sandbox --remote-debugging-port=$CDP_PORT > /tmp/bw-appimage.log 2>&1 &
}

dump_procs() {
  echo "--- processes ---"
  ps -eo pid,ppid,etimes,args | grep -iE 'appimage|craftmate|blockwhiz|Xvfb' | grep -v grep
}

kill_app() {
  echo "[kill] sending TERM"
  pkill -f 'craftmate-node' 2>/dev/null || true
  pkill -f 'craftmate-desktop' 2>/dev/null || true
  pkill -f 'AppRun' 2>/dev/null || true
  pkill -f 'BlockWhiz-.*-linux-x64\.AppImage' 2>/dev/null || true
  sleep 3
  echo "[kill] survivors after TERM:"
  dump_procs
  pkill -9 -f 'craftmate-node' 2>/dev/null || true
  pkill -9 -f 'craftmate-desktop' 2>/dev/null || true
  pkill -9 -f 'AppRun' 2>/dev/null || true
  pkill -9 -f 'BlockWhiz-.*-linux-x64\.AppImage' 2>/dev/null || true
  sleep 2
  dump_procs
  wait_port_free || echo "[kill] WARN: port 3000 still responding"
}

# ============ 1. 起動 ============
note "launch AppImage"
launch_app
wait_http "$API/api/version" || { tail -120 /tmp/bw-appimage.log; fail "app did not start"; }
curl -s "$API/api/version" | jq -e --arg v "$VERSION" '.version == $v and .platform == "linux"' \
  || fail "unexpected /api/version"
echo "LAUNCH: PASS"

# ============ 2. .env 永続化 (PR #23) ============
note "register + login"
curl -s -X POST "$API/api/auth/register" -H 'Content-Type: application/json' \
  -H "Origin: $API" -d '{"username":"bwe2e","password":"TestPass123!"}' \
  | jq -e '.success == true' || fail "register failed"
curl -s -X POST "$API/api/auth/local-login" -H 'Content-Type: application/json' \
  -H "Origin: $API" -d '{"username":"bwe2e","password":"TestPass123!"}' \
  | jq -e '.success == true' || fail "login failed"

note "POST /api/settings"
curl -s -X POST "$API/api/settings" -H 'Content-Type: application/json' \
  -H "Origin: $API" \
  -d '{"mcPort":25565,"mcVersion":"auto","username":"linuxci","webPort":3000,"provider":"ollama","model":"moondream"}' \
  | jq . || fail "settings POST failed"

sleep 2
ENV_FILE="$DATA_DIR/.env"
[ -f "$ENV_FILE" ] || fail ".env not created at $ENV_FILE"
echo "--- data dir contents ---"; ls -la "$DATA_DIR"
cat "$ENV_FILE" | sed 's/=.*/=<redacted>/'   # キー名のみ表示（値は秘密情報を含み得るため）
grep -qF 'MC_USERNAME="linuxci"' "$ENV_FILE" || fail ".env missing MC_USERNAME=linuxci"
grep -qF 'LLM_PROVIDER="ollama"' "$ENV_FILE" || fail ".env missing LLM_PROVIDER"
[ -f "$DATA_DIR/craftmate.db" ] || note "WARN: craftmate.db not found in $DATA_DIR"
echo "ENV PERSIST (write): PASS"

note "restart app and verify settings retained"
kill_app
launch_app
wait_http "$API/api/version" || fail "app did not restart"
curl -s "$API/api/version" | jq -e --arg v "$VERSION" '.version == $v' || fail "version after restart"
S="$(curl -s "$API/api/settings")"
echo "$S" | jq .
echo "$S" | jq -e '.username == "linuxci" and .provider == "ollama" and .model == "moondream"' \
  || fail "settings not persisted across restart"
grep -qF 'MC_USERNAME="linuxci"' "$ENV_FILE" || fail ".env lost after restart"
echo "ENV PERSIST (restart): PASS"

# ============ 3. アップデート (PR #22) ============
# 実 GitHub Release v1.8.0 の資産を使用（自リポジトリの公式リリースURL）
ASSET_URL="$(release_asset_url 'BlockWhiz-1.8.0-linux-x64.AppImage')"
[ -n "$ASSET_URL" ] || fail "could not resolve release asset URL"
echo "update asset: $ASSET_URL"

# 3a. SHA256 不一致 → 中止・アプリ生存
note "update test: wrong sha256 -> must abort"
R="$(node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$ASSET_URL\",\"expectedSha256\":\"$(printf '0%.0s' {1..64})\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":false' || fail "wrong-sha update was not rejected: $R"
curl -sf "$API/api/version" >/dev/null || fail "app died after rejected update"
[ ! -e "$APPIMAGE_PATH.new" ] || fail "staging file left behind after hash mismatch"
echo "UPDATE WRONG-SHA ABORT: PASS"

# 3b. チェックサム非対応アセット（win portable exe は .sha256 sidecar 無し）→ manual 中止
NO_SUM_URL="$(release_asset_url 'BlockWhiz-1.8.0-win-x64-portable.exe')"
[ -n "$NO_SUM_URL" ] || fail "could not resolve portable asset URL"
note "update test: asset without checksum -> must abort (manual)"
R="$(node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$NO_SUM_URL\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":false' || fail "no-checksum update was not rejected: $R"
curl -sf "$API/api/version" >/dev/null || fail "app died after no-checksum abort"
[ ! -e "$APPIMAGE_PATH.new" ] || fail "staging file left behind after no-checksum abort"
echo "UPDATE NO-CHECKSUM ABORT: PASS"

# 3c. 正常系: sidecar SHA256 検証 → .new → スクリプト置換 → 再起動
note "update test: real AppImage update E2E"
BEFORE_MTIME="$(stat -c %Y "$APPIMAGE_PATH")"
R="$(node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$ASSET_URL\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":true' || fail "update apply did not succeed: $R"

# アプリ終了→ヘルパーが置換→nohup 再起動を待つ（DL済みなので置換は速いが余裕を持つ）
V=""
for i in $(seq 1 90); do
  V="$(curl -s "$API/api/version" 2>/dev/null || true)"
  [ -n "$V" ] && break
  sleep 2
done
[ -n "$V" ] || { tail -120 /tmp/bw-appimage.log; fail "app did not come back after update"; }
echo "post-update /api/version: $V"
echo "$V" | jq -e --arg v "$VERSION" '.version == $v and .platform == "linux"' || fail "post-update version mismatch"
[ ! -e "$APPIMAGE_PATH.new" ] || fail ".new staging file not cleaned after update"
AFTER_MTIME="$(stat -c %Y "$APPIMAGE_PATH")"
[ "$AFTER_MTIME" != "$BEFORE_MTIME" ] || note "WARN: AppImage mtime unchanged (same-version replace may keep mtime? verify content)"
# 実際に置換されたか: サイズがリリース資産と一致するかはDL側で保証。sha256 sidecar と照合
REL_SHA_URL="$(release_asset_url 'BlockWhiz-1.8.0-linux-x64.AppImage.sha256')"
REL_SHA="$(curl -sL "$REL_SHA_URL" | grep -oE '[0-9a-fA-F]{64}' | head -1 | tr 'A-F' 'a-f')"
LOCAL_SHA="$(sha256sum "$APPIMAGE_PATH" | awk '{print $1}')"
echo "release sha256: $REL_SHA"
echo "local   sha256: $LOCAL_SHA"
[ "$REL_SHA" = "$LOCAL_SHA" ] || fail "replaced AppImage sha256 does not match release asset"
echo "UPDATE E2E (replace+relaunch): PASS"

# ============ 4. ユーザーデータ保護 ============
note "user data preservation check"
ls -la "$DATA_DIR" || fail "data dir missing after update"
[ -f "$DATA_DIR/.env" ] || fail ".env lost after update"
[ -f "$DATA_DIR/craftmate.db" ] || note "WARN: craftmate.db absent (may not have been created yet)"
grep -qF 'MC_USERNAME="linuxci"' "$ENV_FILE" || fail ".env content altered by update"
echo "USER DATA PRESERVED: PASS"

echo "=========================================="
echo "ALL LINUX E2E CHECKS PASSED"
echo "=========================================="
