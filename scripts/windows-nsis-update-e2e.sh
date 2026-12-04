#!/usr/bin/env bash
# BlockWhiz Windows NSIS (electron-builder) アップデート E2E
# (GitHub Actions windows-latest 専用)
# fix/update-stale-server の検証: quitForUpdate により旧 craftmate-node
# 孤児が残らず、NSIS サイレントインストール後の /api/version が新版を返すこと。
set -u
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./package.json').version")"
UPDATE_VERSION="1.8.0"
API="http://127.0.0.1:3000"

fail() { echo "E2E FAIL: $1"; exit 1; }
note() { echo "== $1"; }

wait_http() {
  local waited=0
  for i in $(seq 1 120); do
    if curl -sf --max-time 3 "$1" >/dev/null 2>&1; then return 0; fi
    sleep 2; waited=$((waited + 2))
    if [ $((i % 15)) -eq 0 ]; then echo "[wait] ${waited}s for $1"; fi
  done
  return 1
}

SETUP="$(find artifacts -name "BlockWhiz-Setup-${VERSION}-win-x64.exe" ! -name "*portable*" | head -1)"
[ -n "$SETUP" ] && [ -f "$SETUP" ] || fail "NSIS setup exe not found in artifacts"
echo "setup: $SETUP"

REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
release_asset_url() {
  gh api "repos/$REPO/releases/tags/v1.8.0" \
    -q ".assets[] | select(.name == \"$1\") | .browser_download_url"
}
UPDATE_ASSET="BlockWhiz-Setup-${UPDATE_VERSION}-win-x64.exe"
ASSET_URL="$(release_asset_url "$UPDATE_ASSET")"
[ -n "$ASSET_URL" ] || fail "could not resolve v1.8.0 setup asset URL"
ASSET_SHA="$(gh api "repos/$REPO/releases/tags/v1.8.0" \
  -q ".assets[] | select(.name == \"$UPDATE_ASSET\") | .digest" | sed 's/^sha256://' | tr 'A-F' 'a-f')"
[[ "$ASSET_SHA" =~ ^[0-9a-f]{64}$ ]] || fail "could not resolve asset digest: $ASSET_SHA"
echo "update asset: $ASSET_URL"
echo "asset sha256: $ASSET_SHA"

# ============ 1. サイレントインストール ============
note "silent install $VERSION"
# Git Bash は "/S" を Windows パスへ変換してしまうため変換を無効化する
# （変換されると GUI が起動して CI で永久にブロックされる）。
MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' timeout 300 "$SETUP" /S || fail "setup /S failed"
INSTALL_DIR="$(cygpath -u "$LOCALAPPDATA")/Programs/BlockWhiz"
EXE="$INSTALL_DIR/BlockWhiz.exe"
for i in $(seq 1 60); do
  [ -f "$EXE" ] && break
  sleep 2
done
[ -f "$EXE" ] || fail "installed exe not found: $EXE"
echo "installed: $EXE"

# ============ 2. 起動 ============
note "launch installed app"
"$EXE" --remote-debugging-port=9222 > /tmp/bw-nsis-app.log 2>&1 &
wait_http "$API/api/version" || { tail -80 /tmp/bw-nsis-app.log; fail "app did not start"; }
curl -s "$API/api/version" | jq -e --arg v "$VERSION" '.version == $v and .platform == "win32"' \
  || fail "unexpected /api/version"
echo "LAUNCH: PASS"

# ============ 3. 設定マーカー（更新後の .env 復元確認用） ============
curl -s -X POST "$API/api/auth/register" -H 'Content-Type: application/json' \
  -H "Origin: $API" -d '{"username":"bwnsis","password":"TestPass123!"}' \
  | jq -e '.success == true' || fail "register failed"
curl -s -X POST "$API/api/auth/local-login" -H 'Content-Type: application/json' \
  -H "Origin: $API" -d '{"username":"bwnsis","password":"TestPass123!"}' \
  | jq -e '.success == true' || fail "login failed"
curl -s -X POST "$API/api/settings" -H 'Content-Type: application/json' \
  -H "Origin: $API" \
  -d '{"mcPort":25565,"mcVersion":"auto","username":"nsisci","webPort":3000,"provider":"ollama","model":"moondream"}' \
  | jq . || fail "settings POST failed"
sleep 2
ENV_FILE="$INSTALL_DIR/resources/payload/.env"
[ -f "$ENV_FILE" ] || fail ".env not found at $ENV_FILE"
grep -qF 'MC_USERNAME="nsisci"' "$ENV_FILE" || fail ".env missing marker"
echo "ENV MARKER: PASS"

# ============ 4. 更新テスト ============
note "update test: wrong sha256 -> must abort"
R="$(timeout 300 node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$ASSET_URL\",\"expectedSha256\":\"$(printf '0%.0s' {1..64})\",\"latestVersion\":\"$UPDATE_VERSION\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":false' || fail "wrong-sha update was not rejected: $R"
curl -sf "$API/api/version" >/dev/null || fail "app died after rejected update"
echo "UPDATE WRONG-SHA ABORT: PASS"

note "update test: real NSIS update E2E"
R="$(timeout 300 node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$ASSET_URL\",\"expectedSha256\":\"$ASSET_SHA\",\"latestVersion\":\"$UPDATE_VERSION\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":true' || fail "update apply did not succeed: $R"

# ヘルパーが PID 終了待ち→ポート解放待ち→setup /S→.env復元→再起動を行う
V=""
for i in $(seq 1 150); do
  V="$(curl -s --max-time 3 "$API/api/version" 2>/dev/null || true)"
  [ -n "$V" ] && echo "$V" | jq -e --arg v "$UPDATE_VERSION" '.version == $v' >/dev/null 2>&1 && break
  sleep 2
done
echo "post-update /api/version: $V"
echo "$V" | jq -e --arg v "$UPDATE_VERSION" '.version == $v and .platform == "win32"' \
  || { echo "POST-UPDATE VERSION MISMATCH (stale-server bug?)"; tail -80 /tmp/bw-nsis-app.log; fail "post-update version mismatch"; }
echo "UPDATE E2E (nsis install+relaunch): PASS"

# ============ 5. データ保持 ============
note "user data preservation check"
[ -f "$ENV_FILE" ] || fail ".env lost after update"
grep -qF 'MC_USERNAME="nsisci"' "$ENV_FILE" || fail ".env content altered by update"
echo "USER DATA PRESERVED: PASS"

# ============ 6. 孤児チェック ============
note "orphan check"
ORPHANS="$(tasklist //FI "IMAGENAME eq craftmate-node.exe" 2>/dev/null | grep -c craftmate-node || true)"
echo "craftmate-node.exe processes: $ORPHANS"
[ "$ORPHANS" -le 1 ] || fail "multiple craftmate-node processes (possible orphan): $ORPHANS"
echo "NO ORPHAN SERVER: PASS"

echo "=========================================="
echo "WINDOWS NSIS UPDATE E2E PASSED"
echo "=========================================="
