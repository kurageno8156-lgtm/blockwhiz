// Neon Managed Better Auth 独立検証スクリプト（staging 専用・要管理者承認後に実行）
//
// 前提:
//   - staging ブランチで `neon neon-auth enable` 済み（管理者操作）
//   - .env.local に NEON_AUTH_BASE_URL を設定（値は秘匿・表示しない）
//   - 既存認証・DB・production には一切触れない
//
// 実行: node --env-file=.env.local tests/neon-auth-verify.mjs
//
// 安全設計:
//   - NEON_AUTH_BASE_URL 未設定 → SKIP（接続しない）
//   - テストユーザーは実行毎にランダム生成（bw-neon-test+<rand>@example.com）
//   - パスワード・トークン・Cookie は一切ログに出さない
//   - ユーザー削除は NEON_API_KEY + branch_id がある場合のみ試行（なければ手動削除を案内）

import crypto from 'node:crypto';
import {
  createNeonAuthClient,
  verifyNeonJwt,
  neonAuthOrigin,
  cookiePairs,
  mergeCookies,
} from '../dist/neon-auth.js';

const BASE_URL = process.env.NEON_AUTH_BASE_URL;
if (!BASE_URL) {
  console.log('SKIP: NEON_AUTH_BASE_URL is not set (no Neon Auth configured)');
  process.exit(0);
}

// staging 専用ガード: base_url が neonauth ホストであることを確認
// （誤って production や他サービスのURLを設定した場合に備える）
let host = '';
try { host = new URL(BASE_URL).hostname; } catch { /* fallthrough */ }
if (!host.endsWith('.neon.tech') && !host.endsWith('.neon.build')) {
  console.error('FAIL: NEON_AUTH_BASE_URL does not look like a Neon Auth endpoint');
  process.exit(1);
}

const client = createNeonAuthClient({ baseUrl: BASE_URL });
const origin = neonAuthOrigin(BASE_URL);
const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'ok' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

// テストユーザー（example.com = 実メール不達・共有SMTP送信なし）
const email = `bw-neon-test+${crypto.randomBytes(6).toString('hex')}@example.com`;
const password = `T!${crypto.randomBytes(12).toString('base64url')}x9`;

let userId = null;
let cookie = null;
let jwt = null;

try {
  // T-1: signUp.email
  const su = await client.signUpEmail({ email, password, name: 'BW Neon Verify' });
  ok('signUp.email', !su.error && su.data, su.error?.message ?? '');
  userId = su.data?.user?.id ?? su.data?.session?.user?.id ?? null;

  // T-2: signIn.email
  const si = await client.signInEmail({ email, password });
  ok('signIn.email', !si.error && si.data, si.error?.message ?? '');
  cookie = mergeCookies(cookie, si._setCookies) ?? cookiePairs(si._setCookies) ?? null;
  const sessionUser = si.data?.user ?? si.data?.session?.user;
  userId = userId ?? sessionUser?.id ?? null;
  ok('session.user.id present', !!sessionUser?.id);

  // T-3: getSession (Cookie)
  const gs = await client.getSession({ cookie: cookie ?? undefined });
  ok('getSession (cookie)', !gs.error && !!gs.data?.user, gs.error?.message ?? '');
  // getSession が Set-Cookie を返した場合は Cookie を更新して引き継ぐ
  cookie = mergeCookies(cookie ?? undefined, gs._setCookies) ?? cookie;
  jwt = gs.data?.session?.token ?? si.data?.session?.token ?? null;

  // T-4: JWT (EdDSA) 検証 — issuer/audience = origin
  if (jwt) {
    try {
      const payload = await verifyNeonJwt(jwt, BASE_URL);
      ok('verifyNeonJwt (EdDSA, iss=aud=origin)', payload.sub === userId || !!payload.sub);
    } catch (e) {
      ok('verifyNeonJwt (EdDSA, iss=aud=origin)', false, e.message);
    }
  } else {
    ok('verifyNeonJwt', false, 'no JWT in session response');
  }

  // T-5: signOut
  const so = await client.signOut({ cookie: cookie ?? undefined });
  ok('signOut', !so.error, so.error?.message ?? '');
  // signOut の Cookie 削除指示（Max-Age=0 等）を反映してから再検証
  cookie = mergeCookies(cookie ?? undefined, so._setCookies) ?? null;
  const gs2 = await client.getSession({ cookie: cookie ?? undefined });
  ok('session invalidated after signOut', !gs2.data?.user, '');
} catch (e) {
  ok('unexpected error', false, e.message);
}

// T-6: テストユーザー削除 — 削除の完全性が未確認のため、明示的な opt-in
// フラグ NEON_AUTH_ALLOW_DELETE=1 がある場合のみ自動実行する。
// （不可逆操作。未設定時は手動削除コマンドを案内するのみ）
const apiKey = process.env.NEON_API_KEY;
const projectId = process.env.NEON_PROJECT_ID;
const branchId = process.env.NEON_AUTH_BRANCH_ID;
const allowDelete = process.env.NEON_AUTH_ALLOW_DELETE === '1';
if (allowDelete && apiKey && projectId && branchId && userId) {
  try {
    const res = await fetch(
      `https://console.neon.tech/api/v2/projects/${projectId}/branches/${branchId}/auth/users/${userId}`,
      { method: 'DELETE', headers: { authorization: `Bearer ${apiKey}` } },
    );
    ok('delete test user (API)', res.ok || res.status === 404, `HTTP ${res.status}`);
  } catch (e) {
    ok('delete test user (API)', false, e.message);
  }
} else {
  console.log('info  test user deletion skipped (NEON_API_KEY/NEON_PROJECT_ID/NEON_AUTH_BRANCH_ID 未設定)');
  console.log(`info  manual delete: neon neon-auth user delete ${userId ?? '<id>'} --branch <staging>`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
