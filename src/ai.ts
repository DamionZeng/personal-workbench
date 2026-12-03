import { api } from "./api";

export interface AiProvider {
  id: string;
  name: string;
  base: string;
  model: string;
  color: string;
}

/** 内置的 OpenAI 兼容服务商，选择后自动填充接口地址与默认模型 */
export const AI_PROVIDERS: AiProvider[] = [
  { id: "deepseek", name: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat", color: "#4d6bfe" },
  { id: "doubao", name: "火山引擎（豆包）", base: "https://ark.cn-beijing.volces.com/api/v3", model: "doubao-1-5-pro-32k-250115", color: "#1664ff" },
  { id: "zhipu", name: "智谱", base: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash", color: "#3859ff" },
  { id: "kimi", name: "Kimi", base: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k", color: "#111827" },
  { id: "qwen", name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", color: "#6f42c1" },
  { id: "mimo", name: "小米 MiMo", base: "https://api.siliconflow.cn/v1", model: "XiaomiMiMo/MiMo-7B-RL", color: "#ff6900" },
  { id: "siliconflow", name: "硅基流动", base: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen2.5-7B-Instruct", color: "#10b981" },
  { id: "openai", name: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini", color: "#10a37f" },
  { id: "xai", name: "xAI", base: "https://api.x.ai/v1", model: "grok-2-latest", color: "#1f2937" },
  { id: "openrouter", name: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", color: "#6366f1" },
  { id: "custom", name: "自定义", base: "", model: "", color: "#64748b" },
];

export function findProvider(id: string | undefined): AiProvider {
  return AI_PROVIDERS.find((p) => p.id === id) ?? AI_PROVIDERS[0];
}

/** 用户配置的模型条目 */
export interface AiModelConfig {
  id: string;
  name: string;
  base: string;
  model: string;
  key: string;
}

export function newAiModelId(): string {
  return `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function parseAiModels(raw: string | undefined): AiModelConfig[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data
      .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
      .map((m) => ({
        id: typeof m.id === "string" && m.id ? m.id : newAiModelId(),
        name: String(m.name ?? "").trim(),
        base: String(m.base ?? "").trim(),
        model: String(m.model ?? "").trim(),
        key: String(m.key ?? "").trim(),
      }));
  } catch {
    return [];
  }
}

export function serializeAiModels(list: AiModelConfig[]): string {
  return JSON.stringify(
    list.map(({ id, name, base, model, key }) => ({ id, name, base, model, key })),
  );
}

/** 读取模型列表；无 ai_models 时兼容旧的单项配置 */
export function readAiModels(settings: Record<string, string>): AiModelConfig[] {
  const list = parseAiModels(settings.ai_models);
  if (list.length > 0) return list;
  const legacyKey = (settings.ai_api_key ?? "").trim();
  const legacyBase = (settings.ai_base_url ?? "").trim();
  if (!legacyKey && !legacyBase) return [];
  const p = findProvider(settings.ai_provider);
  return [
    {
      id: "legacy",
      name: p.name,
      base: legacyBase || p.base,
      model: (settings.ai_model ?? "").trim() || p.model,
      key: legacyKey,
    },
  ];
}

/** 用最小请求测试模型连通性 */
export async function testAiModel(model: AiModelConfig): Promise<void> {
  const base = model.base.trim().replace(/\/+$/, "");
  if (!base) throw new Error("请先填写接口地址");
  if (!model.model.trim()) throw new Error("请先填写模型");
  if (!model.key.trim()) throw new Error("请先填写 API Key");
  const url = `${base}/chat/completions`;
  const key = model.key.trim();
  const body = JSON.stringify({
    model: model.model.trim(),
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 1,
    stream: false,
  });

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body,
    });
  } catch {
    // 本地服务或未开启 CORS 时，浏览器直连会失败，改用系统 curl 代理
    const proxied = await api.llmChat(url, key, body);
    if (!proxied.ok) {
      throw new Error(
        `连接失败（${proxied.status}）${proxied.body ? `：${proxied.body.slice(0, 160)}` : ""}`,
      );
    }
    return;
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `连接失败（${res.status}）${detail ? `：${detail.slice(0, 160)}` : ""}`,
    );
  }
}

/** 语音转文字配置（兼容 OpenAI /audio/transcriptions） */
export interface SttConfig {
  base: string;
  model: string;
  key: string;
}

export function readSttConfig(settings: Record<string, string>): SttConfig {
  return {
    base: (settings.ai_stt_base ?? "").trim(),
    model: (settings.ai_stt_model ?? "").trim(),
    key: (settings.ai_stt_key ?? "").trim(),
  };
}

export function sttReady(cfg: SttConfig): boolean {
  return Boolean(cfg.base && cfg.model && cfg.key);
}

export async function transcribeAudio(blob: Blob, cfg: SttConfig): Promise<string> {
  if (!sttReady(cfg)) throw new Error("尚未配置语音转文字服务");
  const base = cfg.base.replace(/\/+$/, "");
  const type = blob.type || "audio/webm";
  const ext = type.includes("ogg")
    ? "ogg"
    : type.includes("mp4")
      ? "mp4"
      : type.includes("wav")
        ? "wav"
        : "webm";
  const form = new FormData();
  form.append("file", blob, `voice.${ext}`);
  form.append("model", cfg.model);

  let res: Response;
  try {
    res = await fetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.key}` },
      body: form,
    });
  } catch (e) {
    throw new Error(`转写请求失败：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`转写失败（${res.status}）${detail ? `：${detail.slice(0, 160)}` : ""}`);
  }
  const data = await res.json().catch(() => null);
  const text = typeof data?.text === "string" ? data.text.trim() : "";
  if (!text) throw new Error("没有识别到语音内容");
  return text;
}

/** 语音合成配置：系统语音或 OpenAI 兼容 /audio/speech */
export type TtsProvider = "auto" | "system" | "cloud";

export interface TtsConfig {
  provider: TtsProvider;
  base: string;
  model: string;
  voice: string;
  key: string;
  rate: number;
}

export function readTtsConfig(settings: Record<string, string>): TtsConfig {
  const raw = (settings.tts_provider ?? "auto").trim();
  const provider: TtsProvider = raw === "system" || raw === "cloud" ? raw : "auto";
  const rate = Number(settings.tts_rate);
  return {
    provider,
    base: (settings.tts_base ?? "").trim(),
    model: (settings.tts_model ?? "").trim() || "tts-1",
    voice: (settings.tts_voice ?? "").trim() || "alloy",
    key: (settings.tts_key ?? "").trim(),
    rate: Number.isFinite(rate) && rate >= 0.5 && rate <= 2 ? rate : 1,
  };
}

export function ttsCloudReady(cfg: TtsConfig): boolean {
  return Boolean(cfg.base && cfg.model && cfg.key);
}

/** 当前播放的音频与未完成播报的 resolver，停止播报时需要主动结束 Promise */
let currentAudio: HTMLAudioElement | null = null;
let currentUrl = "";
let pendingResolve: (() => void) | null = null;

function settleSpeech() {
  const resolve = pendingResolve;
  pendingResolve = null;
  resolve?.();
}

function pickChineseVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  return voices.find((v) => v.lang?.toLowerCase().startsWith("zh")) ?? null;
}

function speakSystem(text: string, rate: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      reject(new Error("当前环境不支持系统语音"));
      return;
    }
    const synth = window.speechSynthesis;
    synth.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "zh-CN";
    utter.rate = rate;
    const voice = pickChineseVoice();
    if (voice) utter.voice = voice;

    let settled = false;
    let watchdog = 0;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (watchdog) window.clearTimeout(watchdog);
      if (pendingResolve === doneResolver) pendingResolve = null;
      if (err) reject(err);
      else resolve();
    };
    const doneResolver = () => done();
    pendingResolve = doneResolver;

    utter.onend = () => done();
    utter.onerror = (e) =>
      done(new Error(`系统语音播放失败：${e.error ?? "unknown"}`));
    // 某些环境不会触发 onend/onerror，按文本长度兜底结束，避免会话卡在播报态
    watchdog = window.setTimeout(
      () => done(),
      Math.max(4000, text.length * 350),
    );
    synth.speak(utter);
  });
}

function playAudio(blob: Blob): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = url;
    const audio = new Audio(url);
    currentAudio = audio;

    let settled = false;
    let watchdog = 0;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (watchdog) window.clearTimeout(watchdog);
      if (pendingResolve === doneResolver) pendingResolve = null;
      if (currentUrl === url) {
        URL.revokeObjectURL(url);
        currentUrl = "";
      }
      if (currentAudio === audio) currentAudio = null;
      if (err) reject(err);
      else resolve();
    };
    const doneResolver = () => done();
    pendingResolve = doneResolver;

    audio.onended = () => done();
    audio.onerror = () => done(new Error("音频播放失败"));
    audio.play().catch((e) => done(e instanceof Error ? e : new Error(String(e))));
    watchdog = window.setTimeout(() => done(), 60_000);
  });
}

async function speakCloud(text: string, cfg: TtsConfig): Promise<void> {
  const base = cfg.base.replace(/\/+$/, "");
  const body = JSON.stringify({
    model: cfg.model,
    input: text,
    voice: cfg.voice,
    response_format: "mp3",
  });
  const res = await api.ttsSpeech(`${base}/audio/speech`, cfg.key, body);
  if (!res.ok || !res.audio_b64) {
    throw new Error(res.error || `语音合成失败（${res.status}）`);
  }
  const bin = atob(res.audio_b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await playAudio(new Blob([bytes], { type: res.content_type || "audio/mpeg" }));
}

/** 播报一段文字；云端失败时自动回退系统语音 */
export async function speakText(text: string, cfg: TtsConfig): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  stopSpeaking();
  if (cfg.provider === "cloud" || (cfg.provider === "auto" && ttsCloudReady(cfg))) {
    try {
      await speakCloud(clean, cfg);
      return;
    } catch {
      /* 云端失败回退系统语音 */
    }
  }
  await speakSystem(clean, cfg.rate);
}

export function stopSpeaking(): void {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* ignore */
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
    } catch {
      /* ignore */
    }
    currentAudio = null;
  }
  if (currentUrl) {
    URL.revokeObjectURL(currentUrl);
    currentUrl = "";
  }
  settleSpeech();
}

/** 取默认模型：ai_default 指向的条目，失效时取第一个 */
export function resolveAiModel(
  settings: Record<string, string>,
): { list: AiModelConfig[]; current: AiModelConfig | null } {
  const list = readAiModels(settings);
  if (list.length === 0) return { list, current: null };
  const current = list.find((m) => m.id === settings.ai_default) ?? list[0];
  return { list, current };
}
