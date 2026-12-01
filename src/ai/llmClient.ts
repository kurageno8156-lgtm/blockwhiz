import OpenAI from 'openai';
import { BotConfig } from '../config.js';
import { BOT_TOOLS } from './tools.js';

export interface LLMResponse {
  thought?: string;
  toolCall?: {
    name: string;
    args: Record<string, any>;
  };
  textResponse?: string;
}

/** チャット添付（画像/PDF/音声/抽出済みテキスト） */
export interface ChatAttachment {
  kind: 'image' | 'pdf' | 'audio' | 'text';
  mime: string;
  name?: string;
  /** base64 データ（image/pdf/audio） */
  data?: string;
  /** テキスト系ファイルの抽出済み内容 */
  text?: string;
  textTruncated?: boolean;
}

/**
 * モデルがテキスト形式で Action を出力してしまった場合のフォールバックパーサー
 */
function parseToolCallFromText(text: string): { toolCall?: { name: string; args: Record<string, any> }; cleanThought?: string } {
  if (!text) return {};

  const knownTools = BOT_TOOLS.map(t => t.name);

  // パターン1: Action: toolName({"arg": "val"}) または toolName({"arg": "val"})
  for (const toolName of knownTools) {
    const regex = new RegExp(`(?:Action:\\s*)?${toolName}\\s*\\((\\{[\\s\\S]*?\\})\\)`, 'i');
    const match = text.match(regex);
    if (match) {
      try {
        const args = JSON.parse(match[1]);
        const cleanThought = text.replace(match[0], '').trim();
        return {
          toolCall: { name: toolName, args },
          cleanThought: cleanThought || undefined,
        };
      } catch {
        // ignore JSON parse error
      }
    }
  }

  // パターン2: ```json { "action": "toolName", "args": {...} } ``` または { "name": "toolName", "args": {...} }
  const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/i;
  const jsonMatch = text.match(jsonBlockRegex);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]);
      const name = parsed.action || parsed.name || parsed.tool;
      const args = parsed.args || parsed.parameters || parsed.arguments || {};
      if (name && knownTools.includes(name)) {
        const cleanThought = text.replace(jsonMatch[0], '').trim();
        return {
          toolCall: { name, args },
          cleanThought: cleanThought || undefined,
        };
      }
    } catch {
      // ignore
    }
  }

  return {};
}

/**
 * 429エラー文字列から待機秒数を抽出
 */
function extractRetryDelaySeconds(errorMsg: string): number {
  // 例: "Please retry in 38.34s" または "retryDelay":"38s"
  const match1 = errorMsg.match(/retry in\s+([0-9.]+)\s*s/i);
  if (match1) {
    return Math.ceil(parseFloat(match1[1])) + 1;
  }
  const match2 = errorMsg.match(/"retryDelay":\s*"([0-9]+)s"/i);
  if (match2) {
    return parseInt(match2[1], 10) + 1;
  }
  return 10; // デフォルト10秒
}

/**
 * 429 / レート制限系エラーの判定
 */
function isRateLimitError(err: any): boolean {
  const status = err?.status ?? err?.statusCode ?? err?.error?.status;
  if (status === 429) return true;
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('too many requests') ||
    msg.includes('quota') ||
    msg.includes('resource_exhausted')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const RATE_LIMIT_MESSAGE = 'AIの利用制限に達しました。本日の利用上限に達した可能性があります。しばらく待ってから再試行するか、設定で別のAIプロバイダーに切り替えてください。';

export class LLMClient {
  private config: BotConfig;
  private openAiClient: OpenAI | null = null;
  private lastRequestTime: number = 0;
  private minRequestIntervalMs: number = 2500; // 1分間に最大24回以下に制限（15 RPM無料制限を保護）

  constructor(config: BotConfig) {
    this.config = config;

    if (this.config.llmProvider === 'openai' && this.config.openaiApiKey) {
      this.openAiClient = new OpenAI({ apiKey: this.config.openaiApiKey });
    } else if (this.config.llmProvider === 'groq' && this.config.groqApiKey) {
      this.openAiClient = new OpenAI({
        apiKey: this.config.groqApiKey,
        baseURL: 'https://api.groq.com/openai/v1',
      });
    } else if (this.config.llmProvider === 'ollama') {
      this.openAiClient = new OpenAI({
        baseURL: this.config.ollamaBaseUrl,
        apiKey: 'ollama',
      });
    }
  }

  /**
   * レート制限保護のための間隔制御
   */
  private async enforceRateLimit(): Promise<void> {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.minRequestIntervalMs) {
      const waitTime = this.minRequestIntervalMs - elapsed;
      await new Promise(r => setTimeout(r, waitTime));
    }
    this.lastRequestTime = Date.now();
  }

  /**
   * LLMに推論をリクエストし、次のアクション(Tool Call)または回答を取得する
   */
  public async decideNextAction(
    systemPrompt: string,
    history: Array<{ role: 'user' | 'model' | 'assistant'; content: string }>,
    excludeProviders: string[] = []
  ): Promise<LLMResponse> {
    await this.enforceRateLimit();

    try {
      if (this.config.llmProvider === 'gemini') {
        return await this.callGemini(systemPrompt, history);
      }
      return await this.callOpenAI(systemPrompt, history);
    } catch (err: any) {
      if (isRateLimitError(err)) {
        const fallback = this.getFallbackProvider(excludeProviders);
        if (fallback) {
          console.warn(`[LLM] Provider "${this.config.llmProvider}" is rate limited. Falling back to "${fallback}"...`);
          const fallbackClient = new LLMClient({ ...this.config, llmProvider: fallback });
          return fallbackClient.decideNextAction(systemPrompt, history, [...excludeProviders, this.config.llmProvider]);
        }
        console.warn(`[LLM] ${RATE_LIMIT_MESSAGE}`);
        throw new Error(RATE_LIMIT_MESSAGE);
      }
      throw err;
    }
  }

  /**
   * レート制限時に切り替え可能な別プロバイダーを返す（APIキーが設定済みのもの優先）
   */
  private getFallbackProvider(excludeProviders: string[] = []): BotConfig['llmProvider'] | null {
    const excluded = new Set([...excludeProviders, this.config.llmProvider]);
    const candidates: Array<[BotConfig['llmProvider'], boolean]> = [
      ['gemini', !!this.config.geminiApiKey],
      ['openai', !!this.config.openaiApiKey],
      ['groq', !!this.config.groqApiKey],
    ];
    for (const [name, configured] of candidates) {
      if (!excluded.has(name) && configured) return name;
    }
    return null;
  }

  /**
   * Google Gemini API 呼び出し（レート制限自動待機＆リトライ付き）
   */
  private async callGemini(
    systemPrompt: string,
    history: Array<{ role: 'user' | 'model' | 'assistant'; content: string }>
  ): Promise<LLMResponse> {
    const apiKey = this.config.geminiApiKey;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY が設定されていません。.env ファイルを確認してください。');
    }

    const functionDeclarations = BOT_TOOLS.map(tool => {
      const properties: Record<string, any> = {};
      const required: string[] = tool.parameters.required || [];

      for (const [key, prop] of Object.entries(tool.parameters.properties)) {
        let type = 'STRING';
        if (prop.type === 'number') type = 'NUMBER';
        if (prop.type === 'boolean') type = 'BOOLEAN';
        if (prop.type === 'array') type = 'ARRAY';

        properties[key] = {
          type,
          description: prop.description,
        };
      }

      return {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: 'OBJECT',
          properties,
          required,
        },
      };
    });

    const candidateModels = [
      this.config.geminiModel,
      'gemini-3.1-flash-lite',
      'gemini-3.1-flash-lite-preview',
      'gemini-3-flash-preview',
      'gemini-3.7-flash',
      'gemini-flash-latest',
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
    ].filter((v, i, a) => a.indexOf(v) === i);

    const contents = history.map(h => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    }));

    const requestBody = JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      tools: [{ function_declarations: functionDeclarations }],
      contents,
    });

    const LIGHTWEIGHT_MODEL = 'gemini-3.1-flash-lite';

    const GEMINI_TIMEOUT_MS = 45000;
    const GEMINI_TIMEOUT_RETRIES = 2; // 初回 + 2回リトライ（2s, 4s バックオフ）

    const generate = async (modelName: string): Promise<{ data: any; elapsedMs: number }> => {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      const started = Date.now();
      let lastTimeoutError: any = null;
      for (let attempt = 0; attempt <= GEMINI_TIMEOUT_RETRIES; attempt++) {
        if (attempt > 0) {
          const backoffMs = attempt === 1 ? 2000 : 4000;
          console.warn(`[LLM] Gemini ${modelName} timed out. Retry ${attempt}/${GEMINI_TIMEOUT_RETRIES} in ${backoffMs}ms...`);
          await sleep(backoffMs);
        }
        let res: Response;
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: requestBody,
            signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
          });
        } catch (err: any) {
          const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError' ||
            /timed?\s*out|timeout|aborted/i.test(String(err?.message || ''));
          if (isTimeout) {
            lastTimeoutError = err;
            continue; // タイムアウトのみリトライ
          }
          throw err; // タイムアウト以外は即座にエラー
        }
        const elapsedMs = Date.now() - started;
        const text = await res.text();
        if (!res.ok) {
          throw new Error(`Gemini API error ${res.status}: ${text.slice(0, 300)}`);
        }
        console.log(`[LLM] Gemini ${modelName} responded in ${elapsedMs}ms`);
        return { data: JSON.parse(text), elapsedMs };
      }
      throw new Error('AIの応答がタイムアウトしました。もう一度お試しください。');
    };

    let lastError: any = null;
    let result: any = null;

    // まず全候補モデルを順番に即座に試す（モデルごとに個別の無料枠があるため）
    for (const modelName of candidateModels) {
      try {
        console.log(`[LLM] Requesting Gemini model: ${modelName}...`);
        const generated = await generate(modelName);
        result = generated.data;
        if (modelName !== this.config.geminiModel) {
          console.log(`[LLM] Switched to working model: ${modelName}`);
          this.config.geminiModel = modelName;
        }
        // 応答が20秒を超えた場合は次回から軽量モデルを優先する
        if (generated.elapsedMs > 20000 && modelName !== LIGHTWEIGHT_MODEL) {
          console.warn(`[LLM] ${modelName} took ${generated.elapsedMs}ms. Switching default model to ${LIGHTWEIGHT_MODEL} for faster responses.`);
          this.config.geminiModel = LIGHTWEIGHT_MODEL;
        }
        break; // 成功
      } catch (err: any) {
        lastError = err;
        const msg = (err.message || '').toLowerCase();

        // 429(制限), 404(未存在), 503(一時的混雑), 500等の場合は即座に次の別モデルへ切り替えて試行
        if (
          msg.includes('429') ||
          msg.includes('quota') ||
          msg.includes('too many requests') ||
          msg.includes('resource_exhausted') ||
          msg.includes('404') ||
          msg.includes('not found') ||
          msg.includes('no longer available') ||
          msg.includes('503') ||
          msg.includes('service unavailable') ||
          msg.includes('high demand') ||
          msg.includes('overloaded') ||
          msg.includes('500') ||
          msg.includes('internal error')
        ) {
          console.warn(`[LLM] Model "${modelName}" hit temporary error/rate limit (${err.message.substring(0, 100)}...). Switching immediately to next model...`);
          continue;
        }
        throw err;
      }
    }

    // 全モデルがレート制限に達していた場合のみ、少し待機して1度だけ再試行
    if (!result && lastError) {
      const delaySec = extractRetryDelaySeconds(lastError.message || '');
      console.warn(`[LLM] ⏳ All candidate models hit rate limit. Waiting ${delaySec}s before fallback retry...`);
      await sleep(delaySec * 1000);

      for (const modelName of candidateModels) {
        try {
          const generated = await generate(modelName);
          result = generated.data;
          this.config.geminiModel = modelName;
          break;
        } catch {
          // continue
        }
      }
    }

    if (!result) {
      throw lastError || new Error('利用可能なGeminiモデルが見つかりませんでした。');
    }
    const response = result;
    const candidates = response.candidates;

    if (!candidates || candidates.length === 0) {
      const fallbackText = (response.candidates?.[0]?.content?.parts || [])
        .map((p: any) => p.text || '')
        .join('')
        .trim();
      return { textResponse: fallbackText || undefined };
    }

    const firstCandidate = candidates[0];
    const parts = firstCandidate.content.parts;

    let thought = '';
    let toolCall: LLMResponse['toolCall'] = undefined;

    for (const part of parts) {
      if (part.text) {
        thought += part.text;
      }
      if (part.functionCall) {
        toolCall = {
          name: part.functionCall.name,
          args: part.functionCall.args as Record<string, any>,
        };
      }
    }

    // テキストからのフォールバック抽出
    if (!toolCall && thought) {
      const extracted = parseToolCallFromText(thought);
      if (extracted.toolCall) {
        console.log(`[LLM] Extracted Tool Call from text: ${extracted.toolCall.name}(${JSON.stringify(extracted.toolCall.args)})`);
        toolCall = extracted.toolCall;
        thought = extracted.cleanThought || '';
      }
    }

    return {
      thought: thought.trim() || undefined,
      toolCall,
      textResponse: toolCall ? undefined : (thought.trim() || undefined),
    };
  }

  /**
   * 添付ファイル付きのチャット応答（ツール呼び出しなしの純粋な質疑応答）。
   * プロバイダーごとの対応:
   *  - gemini: 画像/PDF/音声/テキスト全て inline_data で送信可能
   *  - openai: 画像(image_url)とテキストのみ。PDF/音声は非対応
   *  - groq: 画像(image_url)とテキストのみ。PDF/音声は非対応
   *  - ollama: 画像(image_url)とテキストのみ（モデルがvision対応の場合）
   */
  public async chatMultimodal(userText: string, attachments: ChatAttachment[], opts?: { timeoutMs?: number }): Promise<string> {
    const timeoutMs = opts?.timeoutMs ?? 60000;
    const provider = this.config.llmProvider;
    const textOnly = attachments.filter(a => a.kind === 'text' && a.text);
    const binary = attachments.filter(a => a.kind !== 'text');

    // プロバイダー能力チェック
    const supportsBinary = provider === 'gemini' || provider === 'openai' || provider === 'groq' || provider === 'ollama';
    const imageCapable = provider !== 'ollama' || /llava|vision|moondream|minicpm|bakllava/i.test(this.config.ollamaModel);
    const nonTextUnsupported = binary.filter(a =>
      (a.kind === 'image' && !imageCapable) ||
      ((a.kind === 'pdf' || a.kind === 'audio') && provider !== 'gemini')
    );
    if (nonTextUnsupported.length > 0) {
      const kinds = [...new Set(nonTextUnsupported.map(a => a.kind))].join(', ');
      throw new Error(`現在のAIプロバイダー（${provider}）は ${kinds} 形式の入力に対応していません。Gemini プロバイダーに切り替えるか、テキスト系ファイルをご利用ください。`);
    }
    void supportsBinary;

    // テキスト添付は全プロバイダー共通で本文へ展開
    let composedText = userText || '';
    for (const a of textOnly) {
      const label = a.name ? `--- 添付ファイル: ${a.name} ---\n` : '';
      const suffix = a.textTruncated ? '\n（※内容が長いため先頭部分のみ送信しています）' : '';
      composedText += `\n\n${label}${a.text}${suffix}`;
    }
    if (!composedText.trim() && binary.length === 0) {
      throw new Error('メッセージまたは添付ファイルが必要です。');
    }

    await this.enforceRateLimit();

    if (provider === 'gemini') {
      return this.chatMultimodalGemini(composedText, binary, timeoutMs);
    }
    return this.chatMultimodalOpenAI(composedText, binary, timeoutMs);
  }

  private async chatMultimodalGemini(text: string, binary: ChatAttachment[], timeoutMs: number): Promise<string> {
    const apiKey = this.config.geminiApiKey;
    if (!apiKey) throw new Error('GEMINI_API_KEY が設定されていません。');
    const modelName = this.config.geminiModel || 'gemini-3.1-flash-lite';
    const parts: any[] = [{ text: text || '添付ファイルの内容を確認して、質問に答えてください。' }];
    for (const a of binary) {
      if (!a.data) continue;
      parts.push({
        inline_data: { mime_type: a.mime, data: a.data },
      });
      if (a.name) parts.push({ text: `(添付ファイル名: ${a.name})` });
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Gemini API error ${res.status}: ${t.slice(0, 200)}`);
    }
    const data: any = await res.json();
    const out = (data?.candidates?.[0]?.content?.parts || [])
      .map((p: any) => p.text || '')
      .join('')
      .trim();
    return out || '（応答がありませんでした）';
  }

  private async chatMultimodalOpenAI(text: string, binary: ChatAttachment[], timeoutMs: number): Promise<string> {
    if (!this.openAiClient) {
      this.openAiClient = new OpenAI({
        apiKey: this.config.llmProvider === 'groq'
          ? this.config.groqApiKey || ''
          : this.config.llmProvider === 'ollama'
            ? 'ollama'
            : this.config.openaiApiKey || '',
        baseURL: this.config.llmProvider === 'ollama'
          ? this.config.ollamaBaseUrl
          : this.config.llmProvider === 'groq'
            ? 'https://api.groq.com/openai/v1'
            : undefined,
      });
    }
    const modelName = this.config.llmProvider === 'ollama'
      ? this.config.ollamaModel
      : this.config.llmProvider === 'groq'
        ? this.config.groqModel
        : this.config.openaiModel;
    const contentParts: any[] = [{ type: 'text', text: text || '添付画像の内容を説明してください。' }];
    for (const a of binary) {
      if (a.kind === 'image' && a.data) {
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:${a.mime};base64,${a.data}` },
        });
      }
    }
    const completion = await this.openAiClient.chat.completions.create({
      model: modelName,
      messages: [{ role: 'user', content: contentParts }],
      max_tokens: 2048,
    }, { timeout: timeoutMs });
    return (completion.choices[0]?.message?.content || '').trim() || '（応答がありませんでした）';
  }

  /**
   * 音声データをテキストに文字起こしする。
   * - gemini: 音声を inline_data で送り「文字起こしのみ」を指示
   * - groq: Whisper API（無料枠）で文字起こし
   * - openai: Whisper API
   * - ollama: 非対応
   */
  public async transcribeAudio(mime: string, dataBase64: string): Promise<string> {
    const provider = this.config.llmProvider;
    if (provider === 'gemini') {
      const apiKey = this.config.geminiApiKey;
      if (!apiKey) throw new Error('GEMINI_API_KEY が設定されていません。');
      const modelName = this.config.geminiModel || 'gemini-3.1-flash-lite';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: 'この音声を日本語で文字起こししてください。文字起こし結果のみを出力し、説明や補足は不要です。' },
              { inline_data: { mime_type: mime, data: dataBase64 } },
            ],
          }],
          generationConfig: { maxOutputTokens: 2048 },
        }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(`Gemini API error ${res.status}: ${t.slice(0, 200)}`);
      }
      const data: any = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => p.text || '')
        .join('')
        .trim();
      return text || '';
    }

    if (provider === 'groq' && this.config.groqApiKey) {
      const buf = Buffer.from(dataBase64, 'base64');
      const ext = mime.includes('webm') ? 'webm' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : 'mp3';
      const form = new FormData();
      form.append('file', new Blob([buf], { type: mime }), `audio.${ext}`);
      form.append('model', 'whisper-large-v3');
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.groqApiKey}` },
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(`Groq Whisper error ${res.status}: ${t.slice(0, 200)}`);
      }
      const data: any = await res.json();
      return String(data?.text || '').trim();
    }

    if (provider === 'openai' && this.config.openaiApiKey) {
      const buf = Buffer.from(dataBase64, 'base64');
      const form = new FormData();
      form.append('file', new Blob([buf], { type: mime }), 'audio.webm');
      form.append('model', 'whisper-1');
      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.openaiApiKey}` },
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(`OpenAI Whisper error ${res.status}: ${t.slice(0, 200)}`);
      }
      const data: any = await res.json();
      return String(data?.text || '').trim();
    }

    throw new Error('現在のAIプロバイダーでは音声文字起こしに対応していません。Gemini / Groq / OpenAI プロバイダーを利用してください。');
  }

  /**
   * ツール非実行の簡易テキスト応答（開始の一言などの生成用）。15秒タイムアウト。
   */
  public async chatOnce(prompt: string, opts?: { maxTokens?: number; timeoutMs?: number; jsonMode?: boolean }): Promise<string> {
    const maxTokens = opts?.maxTokens ?? 512;
    const timeoutMs = opts?.timeoutMs ?? 15000;
    if (this.config.llmProvider === 'gemini') {
      const apiKey = this.config.geminiApiKey;
      if (!apiKey) return '';
      const modelName = this.config.geminiModel || 'gemini-3.1-flash-lite';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      const generationConfig: any = { maxOutputTokens: maxTokens };
      if (opts?.jsonMode) generationConfig.responseMimeType = 'application/json';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return '';
      const data: any = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      return parts.map((p: any) => p.text || '').join('').trim();
    }

    // OpenAI互換プロバイダ（groq/openai/ollama）
    if (!this.openAiClient) {
      this.openAiClient = new OpenAI({
        apiKey: this.config.llmProvider === 'groq'
          ? this.config.groqApiKey || ''
          : this.config.llmProvider === 'ollama'
            ? 'ollama'
            : this.config.openaiApiKey || '',
        baseURL: this.config.llmProvider === 'ollama'
          ? this.config.ollamaBaseUrl
          : this.config.llmProvider === 'groq'
            ? 'https://api.groq.com/openai/v1'
            : undefined,
      });
    }
    const modelName = this.config.llmProvider === 'ollama'
      ? this.config.ollamaModel
      : this.config.llmProvider === 'groq'
        ? this.config.groqModel
        : this.config.openaiModel;
    const completion = await this.openAiClient.chat.completions.create({
      model: modelName,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens,
    });
    return (completion.choices[0]?.message?.content || '').trim();
  }

  /**
   * OpenAI / Ollama API 呼び出し
   */
  private async callOpenAI(
    systemPrompt: string,
    history: Array<{ role: 'user' | 'model' | 'assistant'; content: string }>
  ): Promise<LLMResponse> {
    if (!this.openAiClient) {
      if (this.config.llmProvider === 'openai' && !this.config.openaiApiKey) {
        throw new Error('OPENAI_API_KEY is not configured. Check the .env file.');
      }
      if (this.config.llmProvider === 'groq' && !this.config.groqApiKey) {
        throw new Error('GROQ_API_KEY is not configured. Check the .env file.');
      }
      this.openAiClient = new OpenAI({
        apiKey: this.config.llmProvider === 'groq'
          ? this.config.groqApiKey || ''
          : this.config.openaiApiKey || 'ollama',
        baseURL: this.config.llmProvider === 'ollama'
          ? this.config.ollamaBaseUrl
          : this.config.llmProvider === 'groq'
            ? 'https://api.groq.com/openai/v1'
            : undefined,
      });
    }

    const tools: OpenAI.ChatCompletionTool[] = BOT_TOOLS.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));

    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
      ...history.map(h => ({
        role: (h.role === 'model' ? 'assistant' : h.role) as 'user' | 'assistant',
        content: h.content,
      })),
    ];

    const modelName = this.config.llmProvider === 'ollama'
      ? this.config.ollamaModel
      : this.config.llmProvider === 'groq'
        ? this.config.groqModel
        : this.config.openaiModel;

    // 429(レート制限)の場合は指数バックオフでリトライ（初回 + 最大3回）
    const maxRetries = 3;
    let completion: OpenAI.ChatCompletion | null = null;
    let lastError: any = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        completion = await this.openAiClient.chat.completions.create({
          model: modelName,
          messages,
          tools,
          tool_choice: 'auto',
        });
        break;
      } catch (err: any) {
        lastError = err;
        if (!isRateLimitError(err) || attempt === maxRetries) break;
        const backoffMs = Math.min(8000, 1000 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
        console.warn(`[LLM] Rate limited by ${this.config.llmProvider} (attempt ${attempt + 1}/${maxRetries + 1}). Retrying in ${backoffMs}ms...`);
        await sleep(backoffMs);
      }
    }
    if (!completion) {
      throw lastError || new Error('AI request failed.');
    }

    const choice = completion.choices[0];
    const message = choice.message;

    let thought = message.content || '';
    let toolCall: LLMResponse['toolCall'] = undefined;

    if (message.tool_calls && message.tool_calls.length > 0) {
      const call = message.tool_calls[0];
      if (call.type === 'function') {
        let args = {};
        try {
          args = JSON.parse(call.function.arguments);
        } catch {
          args = {};
        }
        toolCall = {
          name: call.function.name,
          args,
        };
      }
    }

    // テキストからのフォールバック抽出
    if (!toolCall && thought) {
      const extracted = parseToolCallFromText(thought);
      if (extracted.toolCall) {
        toolCall = extracted.toolCall;
        thought = extracted.cleanThought || '';
      }
    }

    return {
      thought: thought.trim() || undefined,
      toolCall,
      textResponse: toolCall ? undefined : (thought.trim() || undefined),
    };
  }
}
