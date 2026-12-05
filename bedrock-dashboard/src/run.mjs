// 素の Node で起動するエントリポイント（Electron 無しでも動作）。
import { createApp } from './app.mjs';

const app = await createApp();
const { port, host } = await app.listen();
console.log(`Bedrock Dashboard listening on http://${host}:${port}`);
process.on('SIGINT', async () => { await app.close(); process.exit(0); });
process.on('SIGTERM', async () => { await app.close(); process.exit(0); });
