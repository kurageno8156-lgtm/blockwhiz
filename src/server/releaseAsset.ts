export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: string;
}

export interface GitHubRelease {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  html_url?: string;
  assets?: ReleaseAsset[];
}

// C# の Version と同じ signed 32-bit component range を使い、
// Setup / Updater / Web の安定版タグ判定を揃える。
const BLOCKWHIZ_TAG = /^v\d+\.\d+\.\d+$/;
const MAX_VERSION_COMPONENT = 2147483647;

export const RELEASE_PAGE_SIZE = 100;
export const MAX_RELEASE_PAGES = 5;

export interface ReleasePageResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export type ReleasePageFetcher = (url: string) => Promise<ReleasePageResponse>;

function parseBlockWhizVersion(tag: string | undefined | null): [number, number, number] | null {
  if (typeof tag !== 'string' || !BLOCKWHIZ_TAG.test(tag)) return null;
  const parts = tag.slice(1).split('.').map(Number);
  if (parts.length !== 3 || parts.some(part => !Number.isInteger(part) || part < 0 || part > MAX_VERSION_COMPONENT)) return null;
  return parts as [number, number, number];
}

export function isBlockWhizReleaseTag(tag: string | undefined | null): boolean {
  return parseBlockWhizVersion(tag) !== null;
}

function compareVersions(left: [number, number, number], right: [number, number, number]): number {
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

// API の作成日時順に依存せず、最大数値バージョンの安定版を選ぶ。
export function selectBlockWhizRelease<T extends GitHubRelease>(releases: T[] | undefined | null): T | undefined {
  if (!releases || releases.length === 0) return undefined;
  let selected: T | undefined;
  let selectedVersion: [number, number, number] | null = null;
  let selectedTag = '';
  for (const release of releases) {
    if (!release || release.draft !== false || release.prerelease !== false) continue;
    const version = parseBlockWhizVersion(release.tag_name);
    if (!version) continue;
    const tag = release.tag_name as string;
    const versionOrder = selectedVersion ? compareVersions(version, selectedVersion) : 1;
    if (versionOrder > 0 || (versionOrder === 0 && tag > selectedTag)) {
      selected = release;
      selectedVersion = version;
      selectedTag = tag;
    }
  }
  return selected;
}

function splitLinkHeader(header: string): string[] {
  const links: string[] = [];
  let inAngle = false;
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < header.length; i++) {
    const char = header[i];
    if (char === '<' && !inQuote) inAngle = true;
    else if (char === '>' && !inQuote) inAngle = false;
    else if (char === '"' && !inAngle) inQuote = !inQuote;
    else if (char === ',' && !inAngle && !inQuote) {
      links.push(header.slice(start, i));
      start = i + 1;
    }
  }
  links.push(header.slice(start));
  return links;
}

function isValidRepository(repository: string): boolean {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return false;
  return repository.split('/').every(part => part !== '.' && part !== '..');
}

function parseCanonicalPageInteger(value: string | undefined): number | null {
  if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > 2147483647) return null;
  return parsed;
}

export function getNextReleasePageUrl(linkHeader: string | null, repository: string, currentPage: number): string | null {
  if (!linkHeader) return null;
  let nextUrl: URL | null = null;
  for (const link of splitLinkHeader(linkHeader)) {
    const match = /^\s*<([^>]+)>\s*(.*)$/.exec(link);
    if (!match) throw new Error('Malformed GitHub Link header.');
    const rel = /(?:^|;)\s*rel\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(match[2]);
    if (!rel) throw new Error('Malformed GitHub Link relation.');
    const relations = (rel[1] || rel[2] || '').split(/\s+/);
    if (!relations.some(value => value.toLowerCase() === 'next')) continue;

    let candidate: URL;
    try { candidate = new URL(match[1]); }
    catch { throw new Error('Invalid GitHub pagination URL.'); }
    if (candidate.protocol !== 'https:' || candidate.hostname.toLowerCase() !== 'api.github.com' ||
        candidate.port !== '' || candidate.username !== '' || candidate.password !== '' || candidate.hash !== '' ||
        candidate.pathname !== `/repos/${repository}/releases`) {
      throw new Error('GitHub pagination link is outside the allowed API endpoint.');
    }
    const queryValues = new Map<string, string>();
    let validQuery = true;
    for (const parameter of candidate.search.slice(1).split('&')) {
      const separator = parameter.indexOf('=');
      if (separator < 0 || parameter.indexOf('=', separator + 1) >= 0) {
        validQuery = false;
        break;
      }
      const key = parameter.slice(0, separator);
      if ((key !== 'per_page' && key !== 'page') || queryValues.has(key)) {
        validQuery = false;
        break;
      }
      queryValues.set(key, parameter.slice(separator + 1));
    }
    const pageSize = parseCanonicalPageInteger(queryValues.get('per_page'));
    const page = parseCanonicalPageInteger(queryValues.get('page'));
    if (!validQuery || queryValues.size !== 2 ||
        pageSize !== RELEASE_PAGE_SIZE || page !== currentPage + 1) {
      throw new Error('GitHub pagination link has invalid page parameters.');
    }
    if (nextUrl && nextUrl.href !== candidate.href) throw new Error('Conflicting next pages in GitHub Link header.');
    nextUrl = candidate;
  }
  return nextUrl ? nextUrl.href : null;
}

// Setup/Updater と同じ取得範囲。全候補が確認できるまで結果を返さず、
// 5ページを超える場合や途中のAPI失敗時は呼び出し元へ例外を返す。
export async function fetchLatestBlockWhizRelease(
  repository: string,
  fetchPage: ReleasePageFetcher,
): Promise<GitHubRelease | undefined> {
  if (!isValidRepository(repository)) throw new Error('Invalid GitHub repository.');
  const releases: GitHubRelease[] = [];
  let page = 1;
  while (true) {
    const url = `https://api.github.com/repos/${repository}/releases?per_page=${RELEASE_PAGE_SIZE}&page=${page}`;
    const response = await fetchPage(url);
    if (!response.ok) throw new Error(`GitHub API ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('Invalid GitHub release list.');
    releases.push(...data as GitHubRelease[]);
    const next = getNextReleasePageUrl(response.headers.get('Link'), repository, page);
    if (!next) {
      if (data.length >= RELEASE_PAGE_SIZE) throw new Error('Full release page has no valid next link.');
      break;
    }
    if (page >= MAX_RELEASE_PAGES) throw new Error('Release scan limit reached; refusing a possibly outdated release.');
    page++;
  }
  return selectBlockWhizRelease(releases);
}

// latest GitHub リリースの assets から自OS/arch用インストーラーを選択する。
// BlockWhiz（electron-builder 命名）を優先し、旧 CraftMate 命名も互換のため許容する。
// 見つからなければ undefined を返し、呼び出し側は downloadUrl=null とする。
// mode: 'nsis' | 'portable' | 'appimage' | 'manual'（win32 のみ NSIS/Portable を区別）
export function findReleaseAsset(
  assets: ReleaseAsset[],
  platform: string,
  arch: string,
  latest: string,
  mode: string = 'nsis',
): ReleaseAsset | undefined {
  if (!assets || assets.length === 0) return undefined;
  const exact = (name: string) => assets.find(a => a.name === name);
  const pattern = (re: RegExp) => assets.find(a => re.test(a.name));

  if (platform === 'win32') {
    if (mode === 'portable') {
      // 新: BlockWhiz-<version>-win-<arch>-portable.exe（electron-builder portable）
      return exact(`BlockWhiz-${latest}-win-${arch}-portable.exe`)
        ?? pattern(new RegExp(`^BlockWhiz-.+-win-${arch}-portable\\.exe$`));
    }
    // 新: BlockWhiz-Setup-<version>-win-<arch>.exe（electron-builder NSIS）
    // 旧: CraftMate_Setup.exe（v1.6.3 以前。arch 表記なし・x64 想定）
    return exact(`BlockWhiz-Setup-${latest}-win-${arch}.exe`)
      ?? pattern(new RegExp(`^BlockWhiz-Setup-.+-win-${arch}\\.exe$`))
      ?? exact('CraftMate_Setup.exe');
  }
  if (platform === 'linux') {
    // 新: BlockWhiz-<version>-linux-<arch>.AppImage
    // 旧: CraftMate-linux-<arch>.AppImage（x64/arm64）
    // deb/tar.gz 版は自動更新非対応のため、手動DL用にも AppImage（全ディストリ
    // 対応の万能形式）を選ぶ。
    const archTokens = arch === 'x64' ? '(?:x64|x86_64)' : arch;
    return exact(`BlockWhiz-${latest}-linux-${arch}.AppImage`)
      ?? pattern(new RegExp(`^BlockWhiz-.+-linux-${archTokens}\\.AppImage$`))
      ?? exact(`CraftMate-linux-${arch}.AppImage`);
  }
  if (platform === 'darwin') {
    // BlockWhiz-macos-<version>-<arch>.dmg（未署名）。自動更新は非対応で、
    // 手動ダウンロード用の正しい arch アセットを返す。
    return exact(`BlockWhiz-macos-${latest}-${arch}.dmg`)
      ?? pattern(new RegExp(`^BlockWhiz-macos-.+-${arch}\\.dmg$`));
  }
  return undefined;
}
