import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const { fetchLatestBlockWhizRelease, getNextReleasePageUrl, MAX_RELEASE_PAGES, RELEASE_PAGE_SIZE, selectBlockWhizRelease } =
  await import('../dist/server/releaseAsset.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'kurageno8156-lgtm/blockwhiz';
const queryCases = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'release-pagination-query-cases.json'), 'utf8'));
const release = (tag, extra = {}) => ({ tag_name: tag, draft: false, prerelease: false, ...extra });
const page = (items, link = null, ok = true, status = 200) => ({
  ok, status,
  headers: { get(name) { return name.toLowerCase() === 'link' ? link : null; } },
  async json() { return items; },
});
const nextLink = (number, host = 'api.github.com', repo = repository) =>
  `<https://${host}/repos/${repo}/releases?per_page=${RELEASE_PAGE_SIZE}&page=${number}>; rel="next"`;

test('Web uses the strict stable-tag rule and numeric ordering shared with C#', () => {
  const selected = selectBlockWhizRelease([
    release('v1.11.0'), release('v1.9.99'),
    release('v99.0.0', { draft: true }), release('v98.0.0', { prerelease: true }),
    { tag_name: 'v97.0.0' }, release('v2147483648.0.0'),
  ]);
  assert.equal(selected?.tag_name, 'v1.11.0');
  const csharp = fs.readFileSync(path.join(root, 'installer', 'ReleasePagination.cs'), 'utf8');
  assert.match(csharp, /PageSize\s*=\s*100/);
  assert.match(csharp, /MaximumPages\s*=\s*5/);
  assert.equal(RELEASE_PAGE_SIZE, 100);
  assert.equal(MAX_RELEASE_PAGES, 5);
});

test('Web scans all pages and chooses the highest numeric stable release', async () => {
  const calls = [];
  const selected = await fetchLatestBlockWhizRelease(repository, async url => {
    calls.push(url);
    if (calls.length === 1) return page([release('v1.9.9'), release('bedrock-dashboard-v5.0.0')], nextLink(2));
    return page([release('v1.10.0'), release('v1.10.1-rc.1')]);
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0], /per_page=100&page=1$/);
  assert.match(calls[1], /per_page=100&page=2$/);
  assert.equal(selected?.tag_name, 'v1.10.0');
});

test('HTTP error on a later page rejects instead of returning an earlier candidate', async () => {
  let calls = 0;
  await assert.rejects(fetchLatestBlockWhizRelease(repository, async () => {
    calls++;
    if (calls === 1) return page([release('v1.9.0')], nextLink(2));
    return page([], null, false, 503);
  }), /GitHub API 503/);
  assert.equal(calls, 2);
});

test('timeout on a later page rejects instead of returning an earlier candidate', async () => {
  let calls = 0;
  await assert.rejects(fetchLatestBlockWhizRelease(repository, async () => {
    calls++;
    if (calls === 1) return page([release('v1.9.0')], nextLink(2));
    throw new DOMException('mock timeout', 'AbortError');
  }), { name: 'AbortError' });
  assert.equal(calls, 2);
});

test('malformed, unsafe, skipped, and duplicate next links reject', async (t) => {
  const badLinks = [
    'not-a-link; rel="next"',
    `<https://evil.example/repos/${repository}/releases?per_page=100&page=2>; rel="next"`,
    `<https://api.github.com/repos/another/repository/releases?per_page=100&page=2>; rel="next"`,
    `<http://api.github.com/repos/${repository}/releases?per_page=100&page=2>; rel="next"`,
    `<https://api.github.com/repos/${repository}/releases?per_page=100&page=4>; rel="next"`,
    `<https://api.github.com/repos/${repository}/releases?per_page=100&page=1>; rel="next"`,
    `<https://api.github.com/repos/${repository}/releases?per_page=30&page=2>; rel="next"`,
    `<https://user@api.github.com/repos/${repository}/releases?per_page=100&page=2>; rel="next"`,
  ];
  for (const link of badLinks) {
    await t.test(link, async () => {
      await assert.rejects(fetchLatestBlockWhizRelease(repository, async () => page([release('v1.8.0')], link)));
    });
  }
  assert.throws(() => getNextReleasePageUrl('<https://api.github.com/repos/' + repository + '/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repos/' + repository + '/releases?per_page=100&page=3>; rel="next"', repository, 1), /invalid page parameters|Conflicting/);
});

test('TypeScript Link query parser matches the shared cross-language ASCII integer cases', async (t) => {
  for (const item of queryCases) {
    await t.test(item.name, () => {
      const link = `<https://api.github.com/repos/${repository}/releases${item.query}>; rel="next"`;
      if (item.accepted) {
        assert.notEqual(getNextReleasePageUrl(link, repository, 1), null);
      } else {
        assert.throws(() => getNextReleasePageUrl(link, repository, 1));
      }
    });
  }
});

test('page cap fails closed even when earlier pages contained stable releases', async () => {
  let calls = 0;
  await assert.rejects(fetchLatestBlockWhizRelease(repository, async () => {
    calls++;
    return page([release('v1.0.0')], nextLink(calls + 1));
  }), /scan limit reached/);
  assert.equal(calls, MAX_RELEASE_PAGES);
});

test('a full page without a next Link fails closed', async () => {
  const full = Array.from({ length: RELEASE_PAGE_SIZE }, (_, index) => release(`v1.${index}.0`));
  await assert.rejects(fetchLatestBlockWhizRelease(repository, async () => page(full)), /Full release page/);
});

test('invalid repository is rejected before the fetcher is called', async () => {
  let calls = 0;
  await assert.rejects(fetchLatestBlockWhizRelease('../other/repo', async () => { calls++; return page([]); }), /Invalid GitHub repository/);
  assert.equal(calls, 0);
});

test('expired Web cache is cleared before pagination and errors do not reuse it', () => {
  const server = fs.readFileSync(path.join(root, 'src', 'server', 'webServer.ts'), 'utf8');
  const routeStart = server.indexOf("this.app.get('/api/version/check'");
  const clear = server.indexOf('this.updateCheckCache = null;', routeStart);
  const fetch = server.indexOf('fetchLatestBlockWhizRelease(repo', routeStart);
  const error = server.indexOf('checkError:', fetch);
  assert.ok(routeStart >= 0 && clear > routeStart && fetch > clear && error > fetch);
});
