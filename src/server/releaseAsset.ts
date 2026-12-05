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

// BlockWhiz 本体の安定版リリースタグは vX.Y.Z 形式のみ。
// bedrock-dashboard-vX.Y.Z や RC 版（vX.Y.Z-rc.1 等）、draft/prerelease を
// 取り違えないよう、Setup.cs / Updater.cs と同一条件でフィルタする。
const BLOCKWHIZ_TAG = /^v\d+\.\d+\.\d+$/;

export function isBlockWhizReleaseTag(tag: string | undefined | null): boolean {
  return typeof tag === 'string' && BLOCKWHIZ_TAG.test(tag);
}

// releases 一覧（created_at 降順）から最初の適格な安定版 BlockWhiz リリースを返す。
// draft / prerelease は必ず除外し、見つからなければ undefined を返す。
export function selectBlockWhizRelease<T extends GitHubRelease>(releases: T[] | undefined | null): T | undefined {
  if (!releases || releases.length === 0) return undefined;
  return releases.find(r => Boolean(r) && r.draft !== true && r.prerelease !== true && isBlockWhizReleaseTag(r.tag_name));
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
