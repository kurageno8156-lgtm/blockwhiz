import dotenv from 'dotenv';
import { ensureEnvFilePath } from './settingsEnv.js';

// Portable/AppImage では永続領域（%LOCALAPPDATA%\CraftMate 等）を使い、
// 旧 payload/.env があれば初回起動時に移行する。webServer.ts の
// 設定読み書きと同一のパス解決を共有する。
dotenv.config({ path: ensureEnvFilePath() });

export interface BotConfig {
  // Minecraft Connection
  mcHost: string;
  mcPort: number;
  mcVersion: string;
  mcUsername: string;
  mcAuth: 'offline' | 'microsoft';

  // AI Brain Settings
  llmProvider: 'gemini' | 'openai' | 'groq' | 'ollama';
  geminiApiKey?: string;
  geminiModel: string;
  openaiApiKey?: string;
  openaiModel: string;
  groqApiKey?: string;
  groqModel: string;
  ollamaBaseUrl: string;
  ollamaModel: string;

  // Web Dashboard
  webPort: number;

  // Agent behavior
  maxAgentSteps: number;
  autoEat: boolean;
  autoArmor: boolean;

  // Admin permissions
  botAllowCommands: boolean;
  botAllowDangerousCommands: boolean;
  botAllowFileOps: boolean;
  botAllowAutoguard: boolean;
}

export const config: BotConfig = {
  mcHost: process.env.MC_HOST || 'localhost',
  mcPort: parseInt(process.env.MC_PORT || '25565', 10),
  mcVersion: process.env.MINECRAFT_VERSION || 'auto',
  mcUsername: process.env.MC_USERNAME || 'AIMAN',
  mcAuth: (process.env.MC_AUTH as 'offline' | 'microsoft') || 'offline',

  llmProvider: (process.env.LLM_PROVIDER as 'gemini' | 'openai' | 'groq' | 'ollama') || 'gemini',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o',
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
  ollamaModel: process.env.OLLAMA_MODEL || 'llama3.1',

  webPort: parseInt(process.env.WEB_PORT || '3000', 10),
  // Enforce a bounded but substantial action budget even when an older .env has a smaller value.
  maxAgentSteps: 100,
  autoEat: process.env.AUTO_EAT !== 'false',
  autoArmor: process.env.AUTO_ARMOR !== 'false',
  botAllowCommands: process.env.BOT_ALLOW_COMMANDS !== 'false',
  botAllowDangerousCommands: process.env.BOT_ALLOW_DANGEROUS_COMMANDS !== 'false',
  botAllowFileOps: process.env.BOT_ALLOW_FILE_OPS !== 'false',
  botAllowAutoguard: process.env.BOT_ALLOW_AUTOGUARD !== 'false',
};
