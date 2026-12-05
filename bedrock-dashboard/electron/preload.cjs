// Bedrock Dashboard preload（最小限。UI は HTTP 経由のため contextBridge は未使用）
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('bedrockDashboard', {
  platform: process.platform,
  version: process.env.npm_package_version || '',
});
