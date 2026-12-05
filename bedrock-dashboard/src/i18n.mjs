// UI 文言 ja/en。サーバー側のイベント/ステータス文言もここに集約する。
const JA = {
  appName: 'Bedrock Dashboard',
  tagline: 'Minecraft Bedrock Dedicated Server 管理・監視ダッシュボード',
  login: { title: 'ログイン', desc: 'OIDC プロバイダーで認証してください', button: 'サインイン', notConfigured: 'OIDC が未設定です。設定画面で Issuer / Client ID を入力してください。', noSession: 'セッションがありません', lang: 'English' },
  tabs: { dashboard: 'ダッシュボード', players: 'プレイヤー', logs: 'ログ', server: 'サーバー情報', settings: '設定' },
  status: {
    running: '稼働中', stopped: '停止中', starting: '起動中', stopping: '停止中', unknown: '不明',
    online: 'オンライン', offline: 'オフライン', connecting: '接続中', connected: '接続済み',
    disconnected: '切断', error: 'エラー', none: '未設定',
  },
  dash: {
    serverStatus: 'サーバー状態', mode: '接続方式', localBds: 'ローカル BDS', remoteRcon: 'リモート RCON',
    uptime: '稼働時間', players: 'プレイヤー', noPlayers: 'プレイヤーなし',
    start: 'サーバー起動', stop: 'サーバー停止', restart: '再起動', save: '保存', list: 'プレイヤー一覧',
    version: 'バージョン', motd: 'MOTD', world: 'ワールド', port: 'ポート', maxPlayers: '最大人数',
    remoteNote: 'リモート監視は未対応です。標準 BDS は RCON をサポートしません（Java Edition 機能）。ローカル管理のみ対応。',
    bdsNotFound: 'BDS が見つかりません。設定で BDS フォルダーを指定してください。',
    chatUnavailableRemote: 'リモート監視は未対応',
    cmdPlaceholder: 'コマンドを入力（例: say こんにちは）', send: '送信',
    rawCmdWarn: '任意コマンドは管理者設定で有効化が必要です',
  },
  players: { title: 'プレイヤー', refresh: '更新', empty: 'プレイヤー情報を取得できません', count: '人', ping: 'Ping' },
  logs: { title: 'ログ', clear: 'クリア', export: 'エクスポート', search: '検索…', filterAll: 'すべて', autoScroll: '自動スクロール', entries: '件', remoteChatNote: 'リモート接続ではチャットは表示されません', system: 'システム', chat: 'チャット', error: 'エラー', info: '情報' },
  server: { title: 'サーバー情報・設定', properties: 'server.properties', reload: '再読込', saveProps: '保存', backups: 'ワールドバックアップ', backupNow: '今すぐバックアップ', restore: '復元', delete: '削除', allowlist: 'allowlist.json', ops: 'ops.json', permissions: 'permissions.json', jsonEdit: 'JSON 編集', worldName: 'ワールド名', gamemode: 'ゲームモード', difficulty: '難易度', pvp: 'PvP', cheats: 'チート', serverPort: 'サーバーポート', levelName: 'レベル名', maxPlayers: '最大プレイヤー数' },
  settings: {
    title: '設定', bdsSection: 'BDS 接続', oidcSection: 'OIDC 認証', appearance: '表示',
    bdsDir: 'BDS フォルダー', bdsDirHint: 'bedrock_server(.exe) があるフォルダー',
    remoteEnabled: 'リモート監視（未対応）', rconHost: '', rconPort: '', rconPassword: '', rconPasswordKeep: '',
    allowRaw: '任意コマンド入力を許可（上級者向け）', pollMs: 'リモート監視間隔(ms)',
    issuer: 'Issuer URL', clientId: 'Client ID', issuerHint: 'OIDC Discovery に対応したプロバイダーの Issuer（例: https://issuer.example.com）', clientIdHint: 'パブリッククライアント用 Client ID（シークレット不要）',
    authSection: '認証', authProvider: 'プロバイダー', clientSecret: 'Client Secret',
    clientSecretHint: ' confidential client 用。未入力なら既存の値を保持します。保存後に再表示されません。',
    clientSecretSet: 'Client Secret: 設定済み', clientSecretUnset: 'Client Secret: 未設定',
    callbackUrl: 'Callback URL', authTest: '接続テスト', authTestOk: '接続テスト成功', authTestFail: '接続テスト失敗',
    authDelete: '認証設定を削除', authDeleted: '認証設定を削除しました', authSave: '認証設定を保存',
    tenant: 'Tenant', providerDocs: 'プロバイダー公式ドキュメント',
    save: '保存', saved: '保存しました', logout: 'ログアウト', loggedInAs: 'ログイン中', sessionExpires: 'セッション',
    dataDir: 'データフォルダー', about: 'このアプリについて', version: 'バージョン', independent: 'BlockWhiz とは独立したアプリです。BlockWhiz のデータにはアクセスしません。',
    requiresRestart: '一部の設定は再起動後に反映されます',
  },
  errors: {
    authRequired: '認証が必要です', forbidden: '権限がありません', notFound: '見つかりません', badRequest: '不正なリクエスト',
    oidcNotConfigured: 'OIDC が設定されていません', loginFailed: 'ログインに失敗しました', sessionExpired: 'セッションの有効期限が切れました。再度ログインしてください',
    providerDenied: 'プロバイダーがログインを拒否しました', invalidState: 'ログイン状態が無効です。もう一度サインインしてください',
    discoveryFailed: 'プロバイダー情報の取得に失敗しました。Issuer URL を確認してください',
    tokenExchangeFailed: 'トークン交換に失敗しました。Client ID / Client Secret を確認してください',
    tokenVerifyFailed: 'ID トークンの検証に失敗しました', userInfoFailed: 'ユーザー情報の取得に失敗しました',
    bdsNotRunning: 'BDS が起動していません', cmdNotAllowed: 'このコマンドは許可されていません', rconFailed: 'リモート監視は未対応です',
    serverError: 'サーバーエラー', conflict: '競合', fileNotFound: 'ファイルが見つかりません',
    secretUnavailable: 'OS の暗号化ストレージが利用できないため Client Secret を保存できません',
  },
  events: {
    serverStarted: 'サーバーを起動しました', serverStopped: 'サーバーを停止しました', serverExited: 'サーバーが終了しました（code={code}）',
    cmdSent: 'コマンド送信: {cmd}', playerJoined: '参加: {name}', playerLeft: '退出: {name}',
    backupDone: 'バックアップ完了: {name}', restoreDone: '復元完了: {name}', loginOk: 'ログインしました', loginFail: 'ログインに失敗しました', logoutOk: 'ログアウトしました',
  },
  time: { justNow: 'たった今', minutesAgo: '{n}分前', hoursAgo: '{n}時間前' },
};

const EN = {
  appName: 'Bedrock Dashboard',
  tagline: 'Minecraft Bedrock Dedicated Server management & monitoring dashboard',
  login: { title: 'Sign in', desc: 'Authenticate with your OIDC provider', button: 'Sign in', notConfigured: 'OIDC is not configured. Set the Issuer / Client ID in Settings.', noSession: 'No active session', lang: '日本語' },
  tabs: { dashboard: 'Dashboard', players: 'Players', logs: 'Logs', server: 'Server Info', settings: 'Settings' },
  status: {
    running: 'Running', stopped: 'Stopped', starting: 'Starting', stopping: 'Stopping', unknown: 'Unknown',
    online: 'Online', offline: 'Offline', connecting: 'Connecting', connected: 'Connected',
    disconnected: 'Disconnected', error: 'Error', none: 'Not set',
  },
  dash: {
    serverStatus: 'Server status', mode: 'Connection', localBds: 'Local BDS', remoteRcon: 'Remote RCON',
    uptime: 'Uptime', players: 'Players', noPlayers: 'No players',
    start: 'Start server', stop: 'Stop server', restart: 'Restart', save: 'Save', list: 'Player list',
    version: 'Version', motd: 'MOTD', world: 'World', port: 'Port', maxPlayers: 'Max players',
    remoteNote: 'Remote monitoring is not supported. Standard BDS has no RCON (Java Edition feature). Local management only.',
    bdsNotFound: 'BDS not found. Set the BDS folder in Settings.',
    chatUnavailableRemote: 'Remote monitoring not supported',
    cmdPlaceholder: 'Enter command (e.g. say hello)', send: 'Send',
    rawCmdWarn: 'Raw commands require admin opt-in in settings',
  },
  players: { title: 'Players', refresh: 'Refresh', empty: 'No player info available', count: '', ping: 'Ping' },
  logs: { title: 'Logs', clear: 'Clear', export: 'Export', search: 'Search…', filterAll: 'All', autoScroll: 'Auto-scroll', entries: '', remoteChatNote: 'Chat is not shown for remote connections', system: 'System', chat: 'Chat', error: 'Error', info: 'Info' },
  server: { title: 'Server info & settings', properties: 'server.properties', reload: 'Reload', saveProps: 'Save', backups: 'World backups', backupNow: 'Backup now', restore: 'Restore', delete: 'Delete', allowlist: 'allowlist.json', ops: 'ops.json', permissions: 'permissions.json', jsonEdit: 'JSON editor', worldName: 'World name', gamemode: 'Game mode', difficulty: 'Difficulty', pvp: 'PvP', cheats: 'Cheats', serverPort: 'Server port', levelName: 'Level name', maxPlayers: 'Max players' },
  settings: {
    title: 'Settings', bdsSection: 'BDS connection', oidcSection: 'OIDC authentication', appearance: 'Appearance',
    bdsDir: 'BDS folder', bdsDirHint: 'Folder containing bedrock_server(.exe)',
    remoteEnabled: 'Remote monitoring (unsupported)', rconHost: '', rconPort: '', rconPassword: '', rconPasswordKeep: '',
    allowRaw: 'Allow raw command input (advanced)', pollMs: 'Remote poll interval (ms)',
    issuer: 'Issuer URL', clientId: 'Client ID', issuerHint: 'Issuer of an OIDC-discovery provider (e.g. https://issuer.example.com)', clientIdHint: 'Public client ID (no secret required)',
    authSection: 'Authentication', authProvider: 'Provider', clientSecret: 'Client Secret',
    clientSecretHint: 'For confidential clients. Leave empty to keep the existing value. Never shown again after saving.',
    clientSecretSet: 'Client Secret: set', clientSecretUnset: 'Client Secret: not set',
    callbackUrl: 'Callback URL', authTest: 'Test connection', authTestOk: 'Connection test OK', authTestFail: 'Connection test failed',
    authDelete: 'Delete auth settings', authDeleted: 'Auth settings deleted', authSave: 'Save auth settings',
    tenant: 'Tenant', providerDocs: 'Provider documentation',
    save: 'Save', saved: 'Saved', logout: 'Log out', loggedInAs: 'Signed in as', sessionExpires: 'Session',
    dataDir: 'Data folder', about: 'About', version: 'Version', independent: 'Independent app — does not access BlockWhiz data.',
    requiresRestart: 'Some settings apply after restart',
  },
  errors: {
    authRequired: 'Authentication required', forbidden: 'Forbidden', notFound: 'Not found', badRequest: 'Bad request',
    oidcNotConfigured: 'OIDC is not configured', loginFailed: 'Login failed', sessionExpired: 'Session expired. Please sign in again',
    providerDenied: 'The provider denied the sign-in request', invalidState: 'Invalid login state. Please sign in again',
    discoveryFailed: 'Failed to fetch provider information. Check the Issuer URL',
    tokenExchangeFailed: 'Token exchange failed. Check the Client ID / Client Secret',
    tokenVerifyFailed: 'ID token verification failed', userInfoFailed: 'Failed to fetch user information',
    bdsNotRunning: 'BDS is not running', cmdNotAllowed: 'Command not allowed', rconFailed: 'Remote monitoring not supported',
    serverError: 'Server error', conflict: 'Conflict', fileNotFound: 'File not found',
    secretUnavailable: 'OS encrypted storage is unavailable; cannot save Client Secret',
  },
  events: {
    serverStarted: 'Server started', serverStopped: 'Server stopped', serverExited: 'Server exited (code={code})',
    cmdSent: 'Command sent: {cmd}', playerJoined: 'Joined: {name}', playerLeft: 'Left: {name}',
    backupDone: 'Backup completed: {name}', restoreDone: 'Restored: {name}', loginOk: 'Signed in', loginFail: 'Sign-in failed', logoutOk: 'Signed out',
  },
  time: { justNow: 'just now', minutesAgo: '{n}m ago', hoursAgo: '{n}h ago' },
};

const dicts = { ja: JA, en: EN };
export function t(lang, key, vars) {
  const dict = dicts[lang] || JA;
  let v = key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), dict);
  if (v === undefined) v = key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), JA) ?? key;
  if (vars) for (const [k, val] of Object.entries(vars)) v = String(v).replaceAll(`{${k}}`, String(val));
  return v;
}
export function langs() { return Object.keys(dicts); }
