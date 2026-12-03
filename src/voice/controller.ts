import {
  readSttConfig,
  readTtsConfig,
  resolveAiModel,
  speakText,
  stopSpeaking,
  sttReady,
  transcribeAudio,
} from "../ai";
import { parseSpokenReply } from "../agent/prompt";
import { summarizeForSpeech } from "../agent/summarize";

export type VoicePhase =
  | "off"
  | "listening"
  | "capturing"
  | "transcribing"
  | "working"
  | "speaking";

export interface VoiceHost {
  getSettings(): Promise<Record<string, string>>;
  /** 执行一轮 Agent，内部负责落库；signal 用于中断 */
  runTurn(
    text: string,
    signal: AbortSignal,
  ): Promise<{ answer: string; denied: boolean }>;
  onPhase(phase: VoicePhase): void;
  onSay(say: string, detail: string): void;
  onError(message: string): void;
}

const VAD_TICK = 50;
const VAD_ON_TICKS = 2;
/** 连续静音 2 秒才判定说完，避免句中正常停顿被截断 */
const VAD_OFF_TICKS = 40;
const VAD_MIN_VOICE_TICKS = 6;
const VAD_THRESHOLD = 0.02;
/** 单句最长 2 分钟，避免长时间口述被上限截断 */
const MAX_UTTERANCE_MS = 120_000;

const END_RE =
  /^(结束|结束对话|退出|退出对话|停止|停止对话|不用了|先这样|再见|拜拜)[。.!！\s]*$/;

/**
 * 连续对话控制器：本地 VAD 门控麦克风，只在检测到人声时才做 STT / Agent / TTS。
 * 待机（off）时不保留任何麦克风、定时器或网络连接。
 */
export class ContinuousVoiceController {
  private host: VoiceHost;
  private phase: VoicePhase = "off";
  private starting = false;
  private disposed = false;

  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private recorder: MediaRecorder | null = null;
  private timer = 0;
  private buf: Float32Array<ArrayBuffer> | null = null;

  /** 每次检测到人声后单独录制的音频分片，天然包含完整的 WebM 头 */
  private chunks: Blob[] = [];

  private speechTicks = 0;
  private silenceTicks = 0;
  private voicedTicks = 0;
  private lastVoiceAt = 0;
  private captureStartAt = 0;

  private autoEndMs = 60_000;
  private briefChars = 40;
  private abort: AbortController | null = null;
  /** ask_user 询问时，等待用户下一句话作为回答 */
  private pendingAnswer: { resolve: (text: string) => void; timer: number } | null = null;

  constructor(host: VoiceHost) {
    this.host = host;
  }

  getPhase(): VoicePhase {
    return this.phase;
  }

  async toggle(): Promise<void> {
    if (this.phase === "off") await this.start();
    else this.stop();
  }

  async start(): Promise<void> {
    if (this.phase !== "off" || this.starting) return;
    this.starting = true;
    this.disposed = false;
    try {
      const settings = await this.host.getSettings();
      const stt = readSttConfig(settings);
      if (!sttReady(stt)) {
        this.host.onError("请先在 AI 服务中配置语音转文字（接口、模型与 Key）");
        this.stop();
        return;
      }

      const autoEnd = Number(settings.voice_auto_end_secs);
      this.autoEndMs =
        Number.isFinite(autoEnd) && autoEnd >= 15 ? autoEnd * 1000 : 60_000;
      const brief = Number(settings.voice_brief_chars);
      this.briefChars = Number.isFinite(brief) && brief >= 10 ? brief : 40;

      this.setPhase("speaking");
      try {
        await speakText("我在，你说", readTtsConfig(settings));
      } catch {
        /* 播报失败不影响继续聆听 */
      }
      if (!this.isSpeaking()) return;

      await this.openMic();
    } catch (e) {
      this.host.onError(e instanceof Error ? e.message : String(e));
      this.stop();
    } finally {
      this.starting = false;
    }
  }

  stop(): void {
    this.setPhase("off");
    this.resolvePendingAnswer("");
    if (this.timer) {
      window.clearInterval(this.timer);
      this.timer = 0;
    }
    this.abort?.abort();
    this.abort = null;

    const recorder = this.recorder;
    this.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try {
        recorder.stop();
      } catch {
        /* ignore */
      }
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;

    const ctx = this.ctx;
    this.ctx = null;
    this.analyser = null;
    this.buf = null;
    if (ctx) ctx.close().catch(() => undefined);

    stopSpeaking();

    this.chunks = [];
    this.speechTicks = 0;
    this.silenceTicks = 0;
    this.voicedTicks = 0;
    this.starting = false;
    this.disposed = true;
  }

  /**
   * 供 Agent 的 ask_user 使用：播报问题后进入聆听，把用户下一句话作为回答返回。
   * 超时或用户结束对话时返回空字符串。
   */
  async captureAnswer(question: string): Promise<string> {
    if (this.phase === "off" || this.pendingAnswer) return "";
    let settings: Record<string, string> = {};
    try {
      settings = await this.host.getSettings();
    } catch {
      settings = {};
    }
    try {
      this.host.onSay(question, "");
      await this.speak(question, settings);
    } catch {
      /* 播报失败仍然可以聆听 */
    }
    if (this.isOff()) return "";
    this.resumeListening();
    return new Promise<string>((resolve) => {
      const timer = window.setTimeout(
        () => this.resolvePendingAnswer(""),
        Math.min(this.autoEndMs, 30_000),
      );
      this.pendingAnswer = { resolve, timer };
    });
  }

  private resolvePendingAnswer(text: string) {
    const pending = this.pendingAnswer;
    if (!pending) return;
    this.pendingAnswer = null;
    window.clearTimeout(pending.timer);
    // 回答后回到工作态，避免误开新一轮任务
    if (this.phase !== "off") this.setPhase("working");
    pending.resolve(text);
  }

  private async openMic(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (this.disposed) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;

    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) throw new Error("当前环境不支持音频处理");
    const ctx = new Ctx();
    await ctx.resume().catch(() => undefined);

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    this.ctx = ctx;
    this.analyser = analyser;
    this.buf = new Float32Array(analyser.fftSize);

    this.lastVoiceAt = Date.now();
    this.speechTicks = 0;
    this.silenceTicks = 0;
    this.voicedTicks = 0;
    this.setPhase("listening");
    this.timer = window.setInterval(() => this.tick(), VAD_TICK);
  }

  private tick(): void {
    const analyser = this.analyser;
    const buf = this.buf;
    if (!analyser || !buf) return;
    if (this.phase !== "listening" && this.phase !== "capturing") return;

    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const voiced = rms >= VAD_THRESHOLD;
    if (voiced) this.lastVoiceAt = Date.now();

    if (this.phase === "listening") {
      if (voiced) {
        this.speechTicks += 1;
        if (this.speechTicks >= VAD_ON_TICKS) {
          this.speechTicks = 0;
          this.beginCapture();
        }
      } else {
        this.speechTicks = 0;
        if (Date.now() - this.lastVoiceAt >= this.autoEndMs) void this.autoEnd();
      }
      return;
    }

    if (voiced) {
      this.silenceTicks = 0;
      this.voicedTicks += 1;
    } else {
      this.silenceTicks += 1;
    }

    if (
      this.voicedTicks >= VAD_MIN_VOICE_TICKS &&
      this.silenceTicks >= VAD_OFF_TICKS
    ) {
      this.finishCapture();
    } else if (Date.now() - this.captureStartAt >= MAX_UTTERANCE_MS) {
      this.finishCapture();
    }
  }

  private beginCapture(): void {
    this.setPhase("capturing");
    this.captureStartAt = Date.now();
    this.voicedTicks = 0;
    this.silenceTicks = 0;
    this.chunks = [];

    const stream = this.stream;
    if (!stream) {
      this.resumeListening();
      return;
    }
    // 每句话单独起一个 MediaRecorder，保证音频文件自带完整 WebM 头，
    // 与手动语音输入产出的格式一致，避免 STT 服务解析失败。
    const preferred = "audio/webm;codecs=opus";
    const recorder = MediaRecorder.isTypeSupported(preferred)
      ? new MediaRecorder(stream, { mimeType: preferred })
      : new MediaRecorder(stream);
    recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.recorder = recorder;
    try {
      recorder.start(250);
    } catch (e) {
      this.recorder = null;
      this.host.onError(e instanceof Error ? e.message : String(e));
      this.resumeListening();
    }
  }

  private finishCapture(): void {
    const recorder = this.recorder;
    this.recorder = null;
    this.setPhase("transcribing");
    if (!recorder) {
      this.resumeListening();
      return;
    }
    const type = recorder.mimeType || "audio/webm";
    recorder.onstop = () => {
      const chunks = this.chunks;
      this.chunks = [];
      if (this.isOff()) return;
      if (!chunks.length) {
        this.resumeListening();
        return;
      }
      void this.handleUtterance(new Blob(chunks, { type }));
    };
    try {
      // 先主动 flush 一次，确保尾部音频进入分片，再停止录音
      recorder.requestData();
    } catch {
      /* ignore */
    }
    try {
      recorder.stop();
    } catch {
      const chunks = this.chunks;
      this.chunks = [];
      if (!chunks.length) {
        this.resumeListening();
        return;
      }
      void this.handleUtterance(new Blob(chunks, { type }));
    }
  }

  private async handleUtterance(blob: Blob): Promise<void> {
    let settings: Record<string, string> = {};
    try {
      settings = await this.host.getSettings();
    } catch {
      settings = {};
    }
    const stt = readSttConfig(settings);
    if (!sttReady(stt)) {
      this.host.onError("请先配置语音转文字服务");
      this.stop();
      return;
    }

    let text = "";
    try {
      text = await transcribeAudio(blob, stt);
    } catch (e) {
      if (this.isOff()) return;
      this.host.onError(e instanceof Error ? e.message : String(e));
      this.resumeListening();
      return;
    }
    if (this.isOff()) return;

    const clean = text.trim();
    if (!clean) {
      this.resumeListening();
      return;
    }
    // ask_user 询问期间，下一句话作为回答，不开启新的任务
    if (this.pendingAnswer) {
      this.resolvePendingAnswer(clean);
      this.setPhase("working");
      return;
    }
    if (END_RE.test(clean)) {
      await this.sayAndStop("好，结束");
      return;
    }

    this.setPhase("working");
    this.chunks = [];
    const controller = new AbortController();
    this.abort = controller;
    try {
      const { answer, denied } = await this.host.runTurn(
        clean,
        controller.signal,
      );
      if (this.isOff()) return;

      // 用同一模型把完整结果压成一句核心结论，避免播报首句或空泛的“已完成”
      const parsed = parseSpokenReply(answer, this.briefChars);
      let summary = "";
      if (!denied && answer.trim().length > 20) {
        try {
          const model = resolveAiModel(settings).current;
          if (model) {
            summary = await summarizeForSpeech(
              answer,
              model,
              controller.signal,
            );
          }
        } catch {
          /* 概括失败时回退到原文首句 */
        }
      }
      if (this.isOff()) return;

      const summarySay = summary
        ? parseSpokenReply(summary, this.briefChars).say
        : "";
      const spoken = denied
        ? "已完成，但有个操作需要你在主窗口确认"
        : summarySay || parsed.say || "已完成";
      this.host.onSay(spoken, parsed.detail);
      await this.speak(spoken, settings);
    } catch (e) {
      if (this.isOff()) return;
      if (e instanceof DOMException && e.name === "AbortError") {
        this.resumeListening();
        return;
      }
      this.host.onError(e instanceof Error ? e.message : String(e));
      try {
        await this.speak("这次没做成，详情可以在主窗口查看", settings);
      } catch {
        /* ignore */
      }
    } finally {
      this.abort = null;
      if (!this.isOff()) this.resumeListening();
    }
  }

  private async speak(
    text: string,
    settings: Record<string, string>,
  ): Promise<void> {
    this.setPhase("speaking");
    try {
      // 播报时暂停本地分析，避免麦克风把助手自己的声音当成用户输入
      await this.ctx?.suspend().catch(() => undefined);
      await speakText(text, readTtsConfig(settings));
    } finally {
      if (this.isSpeaking() && this.ctx) {
        await this.ctx.resume().catch(() => undefined);
      }
    }
  }

  private resumeListening(): void {
    if (this.isOff() || !this.ctx) return;
    this.ctx.resume().catch(() => undefined);
    this.chunks = [];
    this.lastVoiceAt = Date.now();
    this.speechTicks = 0;
    this.silenceTicks = 0;
    this.voicedTicks = 0;
    this.setPhase("listening");
  }

  private async autoEnd(): Promise<void> {
    if (this.phase !== "listening") return;
    if (this.pendingAnswer) {
      this.resolvePendingAnswer("");
      return;
    }
    await this.sayAndStop("好，先到这里");
  }

  private async sayAndStop(text: string): Promise<void> {
    let settings: Record<string, string> = {};
    try {
      settings = await this.host.getSettings();
    } catch {
      settings = {};
    }
    this.setPhase("speaking");
    try {
      await speakText(text, readTtsConfig(settings));
    } catch {
      /* ignore */
    }
    this.stop();
  }

  private isOff(): boolean {
    return this.phase === "off";
  }

  private isSpeaking(): boolean {
    return this.phase === "speaking";
  }

  private setPhase(phase: VoicePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.host.onPhase(phase);
  }
}
