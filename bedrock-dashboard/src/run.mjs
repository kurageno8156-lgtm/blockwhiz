// 素の Node で起動するエントリポイント（Electron 無しでも動作）。
// OS 暗号化ストレージが無いため、Client Secret は保存不可（503）で、
// セッション（refresh_token 等を含む）もディスクに永続化しない。
import { createApp } from './app.mjs';

const app = await createApp({ persistSessions: false });
const { port, host } = await app.listen();
console.log(`Bedrock Dashboard listening on http://${host}:${port}`);
process.on('SIGINT', async () => { await app.close(); process.exit(0); });
process.on('SIGTERM', async () => { await app.close(); process.exit(0); });
