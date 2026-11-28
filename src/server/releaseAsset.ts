export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

// latest GitHub リリースの assets から自OS/arch用インストーラーを選択する。
// BlockWhiz（electron-builder 命名）を優先し、旧 CraftMate 命名も互換のため許容する。
// 見つからなければ undefined を返し、呼び出し側は downloadUrl=null とする。
export function findReleaseAsset(
  assets: ReleaseAsset[],
  platform: string,
  arch: string,
  latest: string,
): ReleaseAsset | undefined {
  if (!assets || assets.length === 0) return undefined;
  const exact = (name: string) => assets.find(a => a.name === name);
  const pattern = (re: RegExp) => assets.find(a => re.test(a.name));

  if (platform === 'win32') {
    // 新: BlockWhiz-Setup-<version>-win-<arch>.exe（electron-builder NSIS）
    // 旧: CraftMate_Setup.exe（v1.6.3 以前。arch 表記なし・x64 想定）
    return exact(`BlockWhiz-Setup-${latest}-win-${arch}.exe`)
      ?? pattern(new RegExp(`^BlockWhiz-Setup-.+-win-${arch}\\.exe$`))
      ?? exact('CraftMate_Setup.exe');
  }
  if (platform === 'linux') {
    // 新: BlockWhiz-<version>-linux-<arch>.AppImage
    // 旧: CraftMate-linux-<arch>.AppImage（x64/arm64）
    const archTokens = arch === 'x64' ? '(?:x64|x86_64)' : arch;
    return exact(`BlockWhiz-${latest}-linux-${arch}.AppImage`)
      ?? pattern(new RegExp(`^BlockWhiz-.+-linux-${archTokens}\\.AppImage$`))
      ?? exact(`CraftMate-linux-${arch}.AppImage`);
  }
  // darwin など他OSは配布アセットなし
  return undefined;
}
