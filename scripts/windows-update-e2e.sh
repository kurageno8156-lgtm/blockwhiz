#!/usr/bin/env bash
# BlockWhiz Windows Portable アップデート E2E (GitHub Actions windows-latest 専用)
# fix/update-stale-server の検証: app.exit→quitForUpdate により
# 旧 craftmate-node 孤児が残らず、更新後 /api/version が新版を返すこと。
set -u
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./package.json').version")"
UPDATE_VERSION="1.8.0"
API="http://127.0.0.1:3000"

fail() { echo "E2E FAIL: $1"; exit 1; }
note() { echo "== $1"; }

wait_http() {
  local waited=0
  for i in $(seq 1 90); do
    if curl -sf --max-time 3 "$1" >/dev/null 2>&1; then return 0; fi
    sleep 2; waited=$((waited + 2))
    if [ $((i % 15)) -eq 0 ]; then echo "[wait] ${waited}s for $1"; fi
  done
  return 1
}

PORTABLE="$(find artifacts -name "BlockWhiz-${VERSION}-win-x64-portable.exe" | head -1)"
[ -n "$PORTABLE" ] && [ -f "$PORTABLE" ] || fail "portable exe not found in artifacts"
echo "portable: $PORTABLE"

REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
release_asset_url() {
  gh api "repos/$REPO/releases/tags/v1.8.0" \
    -q ".assets[] | select(.name == \"$1\") | .browser_download_url"
}
ASSET_NAME="BlockWhiz-${UPDATE_VERSION}-win-x64-portable.exe"
ASSET_URL="$(release_asset_url "$ASSET_NAME")"
[ -n "$ASSET_URL" ] || fail "could not resolve v1.8.0 portable asset URL"
# Windows 資産には .sha256 sidecar が無いため、GitHub API の asset digest を
# expectedSha256 として明示指定する（/api/version/check が行うのと同じ経路）。
ASSET_SHA="$(gh api "repos/$REPO/releases/tags/v1.8.0" \
  -q ".assets[] | select(.name == \"$ASSET_NAME\") | .digest" | sed 's/^sha256://' | tr 'A-F' 'a-f')"
[[ "$ASSET_SHA" =~ ^[0-9a-f]{64}$ ]] || fail "could not resolve asset digest: $ASSET_SHA"
echo "update asset: $ASSET_URL"
echo "asset sha256: $ASSET_SHA"

note "launch portable app"
"$PORTABLE" --remote-debugging-port=9222 > /tmp/bw-win-app.log 2>&1 &
APP_PID=$!
wait_http "$API/api/version" || { tail -80 /tmp/bw-win-app.log; fail "app did not start"; }
curl -s "$API/api/version" | jq -e --arg v "$VERSION" '.version == $v and .platform == "win32"' \
  || fail "unexpected /api/version"
echo "LAUNCH: PASS"

# ============ 更新テスト ============
note "update test: wrong sha256 -> must abort"
R="$(timeout 300 node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$ASSET_URL\",\"expectedSha256\":\"$(printf '0%.0s' {1..64})\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":false' || fail "wrong-sha update was not rejected: $R"
curl -sf "$API/api/version" >/dev/null || fail "app died after rejected update"
[ ! -e "$PORTABLE.new" ] || fail "staging file left behind after hash mismatch"
echo "UPDATE WRONG-SHA ABORT: PASS"

note "update test: real portable update E2E"
R="$(timeout 300 node scripts/linux-update-cdp.mjs "{\"downloadUrl\":\"$ASSET_URL\",\"expectedSha256\":\"$ASSET_SHA\"}")"
echo "apply result: $R"
echo "$R" | grep -q '"ok":true' || fail "update apply did not succeed: $R"

# ヘルパー(cmd)が PID 終了待ち→ポート解放待ち→置換→再起動するのを待つ
V=""
for i in $(seq 1 120); do
  V="$(curl -s --max-time 3 "$API/api/version" 2>/dev/null || true)"
  [ -n "$V" ] && echo "$V" | jq -e --arg v "$UPDATE_VERSION" '.version == $v' >/dev/null 2>&1 && break
  sleep 2
done
echo "post-update /api/version: $V"
echo "$V" | jq -e --arg v "$UPDATE_VERSION" '.version == $v and .platform == "win32"' \
  || { echo "POST-UPDATE VERSION MISMATCH (stale-server bug?)"; tail -80 /tmp/bw-win-app.log; fail "post-update version mismatch"; }
echo "UPDATE E2E (replace+relaunch): PASS"

# 旧 craftmate-node 孤児が残っていないこと:
# 新サーバーが応答している=ポートは新プロセスが保持。孤児が残る場合は
# 旧版が応答し続けるため上記バージョンチェックで既に検出済み。
note "orphan check"
ORPHANS="$(tasklist //FI "IMAGENAME eq craftmate-node.exe" 2>/dev/null | grep -c craftmate-node || true)"
echo "craftmate-node.exe processes: $ORPHANS"
[ "$ORPHANS" -le 1 ] || fail "multiple craftmate-node processes (possible orphan): $ORPHANS"
echo "NO ORPHAN SERVER: PASS"

echo "=========================================="
echo "WINDOWS PORTABLE UPDATE E2E PASSED"
echo "=========================================="
