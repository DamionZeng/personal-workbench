import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  currentMonitor,
  getCurrentWindow,
  LogicalPosition,
  LogicalSize,
  PhysicalPosition,
  primaryMonitor,
} from "@tauri-apps/api/window";
import { ArrowUp, EyeOff, Hand, Heart, Loader2, Mic, PenLine, RotateCw, X } from "lucide-react";
import { api } from "../api";
import { applyTheme } from "../store";
import { readSttConfig, resolveAiModel, sttReady, transcribeAudio } from "../ai";
import { ContinuousVoiceController, type VoicePhase } from "../voice/controller";
import { buildSystemPrompt } from "../agent/prompt";
import { loadAgentExtensions } from "../agent/extensions";
import { runAgent } from "../agent/runtime";
import { parseDisabledTools } from "../agent/tools/preferences";
import type { AskRequest } from "../agent/types";
import { agentSessionStore } from "../agent/session";
import {
  detectSlash,
  enableSlashItem,
  rankSlashItems,
  SlashMenu,
  useSlashItems,
  type SlashItem,
} from "./SlashMenu";
import { parseCapture } from "../utils";

/** 桌宠里的所有对话都归入同一个会话 */
const ROBO_TITLE = "robo";

/** 带上启动时间戳，避免 WebView 缓存旧的 3D 页面 */
const ROBO_SRC = `./robo-pet.html?t=${Date.now()}`;

const SIZES = {
  idle: { w: 160, h: 184 },
  compose: { w: 340, h: 236 },
  bubble: { w: 316, h: 256 },
  menu: { w: 240, h: 344 },
};

function clip(text: string, max = 72) {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 把窗口完整限制在显示器工作区内，避免拖出屏幕后不可见、不可操作 */
async function clampIntoWorkArea(wLogical?: number, hLogical?: number) {
  try {
    const win = getCurrentWindow();
    const mon = (await currentMonitor().catch(() => null)) ?? (await primaryMonitor().catch(() => null));
    if (!mon) return;
    const area = mon.workArea ?? { position: mon.position, size: mon.size };
    const scale = mon.scaleFactor;
    const size =
      wLogical && hLogical
        ? { width: Math.round(wLogical * scale), height: Math.round(hLogical * scale) }
        : await win.outerSize();
    const pos = await win.outerPosition();
    const maxX = area.position.x + area.size.width - size.width;
    const maxY = area.position.y + area.size.height - size.height;
    const nx = Math.max(area.position.x, Math.min(pos.x, maxX));
    const ny = Math.max(area.position.y, Math.min(pos.y, maxY));
    if (nx !== pos.x || ny !== pos.y) {
      await win.setPosition(new PhysicalPosition(nx, ny));
    }
  } catch {
    /* ignore */
  }
}

/** 以窗口右下角为锚点调整尺寸，保证桌宠在屏幕上的位置不变 */
async function fitWindow(w: number, h: number) {
  try {
    const win = getCurrentWindow();
    const [pos, size, scale] = await Promise.all([
      win.outerPosition(),
      win.outerSize(),
      win.scaleFactor(),
    ]);
    const right = pos.x + size.width;
    const bottom = pos.y + size.height;
    await win.setSize(new LogicalSize(w, h));
    const nw = Math.round(w * scale);
    const nh = Math.round(h * scale);
    await win.setPosition(new LogicalPosition((right - nw) / scale, (bottom - nh) / scale));
    await clampIntoWorkArea(w, h);
  } catch {
    /* ignore */
  }
}

type Phase = "idle" | "recording" | "transcribing" | "working";

interface Bubble {
  text: string;
  error?: boolean;
  options?: { label: string; value: string }[];
  onPick?: (value: string) => void;
}

export function PetApp() {
  const [hover, setHover] = useState(false);
  const [compose, setCompose] = useState(false);
  const [text, setText] = useState("");
  const [slash, setSlash] = useState<{ start: number; query: string } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [ready, setReady] = useState(false);
  const [menu, setMenu] = useState(false);
  const [voicePhase, setVoicePhase] = useState<VoicePhase>("off");
  const [voiceSay, setVoiceSay] = useState("");

  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const runSessionRef = useRef("");
  const inputRef = useRef<HTMLInputElement>(null);
  const roboRef = useRef<HTMLIFrameElement>(null);
  const mediaRef = useRef<{ recorder: MediaRecorder; stream: MediaStream } | null>(null);
  const voiceTarget = useRef<"send" | "input">("send");
  const dragRef = useRef<{ sx: number; sy: number; dragged: boolean } | null>(null);
  const suppressClick = useRef(false);
  const voiceCtrlRef = useRef<ContinuousVoiceController | null>(null);
  const voiceWasHidden = useRef(false);
  const prevVoicePhase = useRef<VoicePhase>("off");
  const runTurnRef = useRef<
    (text: string, signal: AbortSignal) => Promise<{ answer: string; denied: boolean }>
  >(async () => ({ answer: "", denied: false }));
  /** 非语音模式下，等待用户点击气泡里的选项 */
  const askResolveRef = useRef<((values: string[]) => void) | null>(null);
  const askTimerRef = useRef(0);

  // 输入框输入 / 时，简要列出已安装的技能与 MCP
  const slashItems = useSlashItems(!!slash);
  const slashList = useMemo(
    () => rankSlashItems(slashItems, slash?.query ?? "", 5),
    [slashItems, slash],
  );
  useEffect(() => {
    setSlashIndex(0);
  }, [slash?.query]);
  useEffect(() => {
    if (slashIndex >= slashList.length) setSlashIndex(0);
  }, [slashList.length, slashIndex]);
  const pickSlash = (item: SlashItem) => {
    if (!slash) return;
    const el = inputRef.current;
    const caret = el?.selectionStart ?? text.length;
    const insert = `${item.hint} `;
    const next = text.slice(0, slash.start) + insert + text.slice(caret);
    const pos = slash.start + insert.length;
    setText(next);
    setSlash(null);
    void enableSlashItem(item).catch(() => undefined);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  // 初始定位到屏幕右下角，再显示窗口，避免启动时闪烁
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const win = getCurrentWindow();
        const mon =
          (await currentMonitor().catch(() => null)) ?? (await primaryMonitor().catch(() => null));
        if (mon) {
          const area = mon.workArea ?? { position: mon.position, size: mon.size };
          const scale = mon.scaleFactor;
          const pw = Math.round(SIZES.idle.w * scale);
          const ph = Math.round(SIZES.idle.h * scale);
          const margin = Math.round(24 * scale);
          await win.setPosition(
            new PhysicalPosition(
              area.position.x + area.size.width - pw - margin,
              area.position.y + area.size.height - ph - margin,
            ),
          );
        } else {
          await win.setPosition(
            new LogicalPosition(
              window.screen.availWidth - SIZES.idle.w - 24,
              window.screen.availHeight - SIZES.idle.h - 24,
            ),
          );
        }
        if (alive) await api.petShow();
      } catch {
        /* 非 Tauri 环境或权限不足时忽略 */
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 拖动结束后（以及程序化移动后）把窗口拉回工作区
  useEffect(() => {
    let un: (() => void) | undefined;
    let timer = 0;
    try {
      getCurrentWindow()
        .onMoved(() => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => clampIntoWorkArea(), 350);
        })
        .then((u) => {
          un = u;
        })
        .catch(() => undefined);
    } catch {
      /* 非 Tauri 环境忽略 */
    }
    return () => {
      window.clearTimeout(timer);
      un?.();
    };
  }, []);

  useEffect(() => {
    api
      .settings()
      .then((r) => applyTheme(r.settings.theme || "system"))
      .catch(() => undefined);
  }, []);

  // 主窗口点击停止时，中断桌宠里正在执行的任务
  useEffect(() => {
    let un: (() => void) | undefined;
    listen<{ sessionId?: string }>("pet-stop", (e) => {
      const target = e.payload?.sessionId;
      if (target && runSessionRef.current && target !== runSessionRef.current) return;
      abortRef.current?.abort();
      setBubble({ text: "正在中断…" });
    })
      .then((u) => {
        un = u;
      })
      .catch(() => undefined);
    return () => un?.();
  }, []);

  // 把旧名字「咪宝」迁移为 robo，保留已有对话
  useEffect(() => {
    agentSessionStore
      .list()
      .then((list) => {
        if (list.some((s) => s.title === ROBO_TITLE)) return;
        const legacy = list.find((s) => s.title === "咪宝");
        if (legacy) agentSessionStore.rename(legacy.id, ROBO_TITLE).catch(() => undefined);
      })
      .catch(() => undefined);
  }, []);

  // Alt+Space 唤起：显示桌宠并打开输入框
  useEffect(() => {
    let un: (() => void) | undefined;
    listen("pet-focus", () => {
      setMenu(false);
      setBubble(null);
      setCompose(true);
      // 可能之前被拖到屏幕外，唤起时先拉回工作区
      clampIntoWorkArea().catch(() => undefined);
      requestAnimationFrame(() => inputRef.current?.focus());
    })
      .then((u) => {
        un = u;
      })
      .catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        voiceCtrlRef.current?.stop();
        setMenu(false);
        setCompose(false);
        setBubble(null);
        setText("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      un?.();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const layout = menu ? "menu" : compose ? "compose" : bubble ? "bubble" : "idle";
  useEffect(() => {
    if (!ready) return;
    const s = SIZES[layout as keyof typeof SIZES];
    fitWindow(s.w, s.h);
  }, [layout, ready]);

  useEffect(() => {
    if (compose) requestAnimationFrame(() => inputRef.current?.focus());
  }, [compose]);

  useEffect(() => {
    return () => {
      const cur = mediaRef.current;
      if (!cur) return;
      try {
        cur.recorder.stop();
      } catch {
        /* ignore */
      }
      cur.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const ensureSession = useCallback(async () => {
    const list = await agentSessionStore.list();
    const found = list.find((s) => s.title === ROBO_TITLE);
    if (found) return found.id;
    // 兼容旧名字「咪宝」，保留已有对话
    const legacy = list.find((s) => s.title === "咪宝");
    if (legacy) {
      await agentSessionStore.rename(legacy.id, ROBO_TITLE);
      return legacy.id;
    }
    const created = await agentSessionStore.create(ROBO_TITLE);
    return created.id;
  }, []);

  /** 执行一轮 robo 对话：落库、广播，返回最终回答与是否有危险操作被拒绝 */
  const runRoboAgent = useCallback(
    async (
      prompt: string,
      opts: { signal?: AbortSignal; voiceMode?: boolean } = {},
    ): Promise<{ answer: string; denied: boolean }> => {
      const { settings } = await api.settings();
      const model = resolveAiModel(settings).current;
      if (!model || !model.key.trim()) {
        throw new Error("还没配置 AI 服务，请先在设置里填写模型与 Key");
      }
      const sessionId = await ensureSession();
      runSessionRef.current = sessionId;
      emit("pet-run", { sessionId, running: true }).catch(() => undefined);

      const history = (await agentSessionStore.load(sessionId)).filter(
        (m) => m.role !== "system",
      );
      const local = new AbortController();
      if (opts.signal) {
        if (opts.signal.aborted) local.abort();
        else
          opts.signal.addEventListener("abort", () => local.abort(), {
            once: true,
          });
      }
      abortRef.current = local;

      let extension: Awaited<ReturnType<typeof loadAgentExtensions>> | null = null;
      try {
        extension = await loadAgentExtensions();
      } catch {
        /* 插件加载失败时退回内置工具 */
      }
      // 本轮开始前做快照，主窗口可据此整轮回退
      let snapshotId: string | undefined;
      try {
        snapshotId = (await api.agentTurnSnapshot()).id;
      } catch {
        /* 快照失败时不阻断对话 */
      }

      let answer = "";
      let denied = false;
      try {
        await runAgent({
          systemPrompt: buildSystemPrompt(
            (settings.profile_name ?? "").trim() || "Damion",
            extension?.promptSuffix ?? "",
            !!opts.voiceMode,
          ),
          history,
          text: prompt,
          model,
          signal: local.signal,
          tools: extension?.tools,
          disabledTools: [...parseDisabledTools(settings.disabled_tools)],
          voiceMode: !!opts.voiceMode,
          sessionId,
          turnMeta: snapshotId ? { snapshot: snapshotId } : undefined,
          callbacks: {
            onDelta: () => undefined,
            onMessage: (message) => {
              if (message.role === "tool" && message.meta?.status === "denied") {
                denied = true;
              }
              if (
                message.role === "assistant" &&
                !message.tool_calls?.length &&
                message.content.trim()
              ) {
                answer = message.content;
              }
              // 落库后广播，主窗口的助手页面可实时看到这条消息
              agentSessionStore
                .append(sessionId, message)
                .then(() => emit("agent-session-changed", { sessionId }))
                .catch(() => undefined);
            },
            // 桌宠没有审批界面：危险操作一律拒绝，需要时到主窗口处理
            onApproval: async () => false,
            onAsk: async (request: AskRequest) => {
              if (opts.voiceMode) {
                const ctrl = voiceCtrlRef.current;
                if (!ctrl) return [];
                const speech = [
                  request.question,
                  request.options.length
                    ? `可选：${request.options.map((o) => o.label).join("、")}`
                    : "",
                ]
                  .filter(Boolean)
                  .join("。");
                const said = await ctrl.captureAnswer(speech);
                return said.trim() ? [said.trim()] : [];
              }
              return new Promise<string[]>((resolve) => {
                askResolveRef.current = resolve;
                window.clearTimeout(askTimerRef.current);
                askTimerRef.current = window.setTimeout(() => {
                  if (askResolveRef.current !== resolve) return;
                  askResolveRef.current = null;
                  setBubble({ text: "等待选择超时，可以先打开 robo 对话继续。" });
                  resolve([]);
                }, 60_000);
                setCompose(false);
                setBubble({
                  text: request.question,
                  options: request.options.map((o) => ({
                    label: o.label,
                    value: o.value ?? o.label,
                  })),
                  onPick: (value) => {
                    window.clearTimeout(askTimerRef.current);
                    askResolveRef.current = null;
                    setBubble(null);
                    resolve([value]);
                  },
                });
              });
            },
          },
        });
        emit("data-changed").catch(() => undefined);
        return { answer, denied };
      } finally {
        window.clearTimeout(askTimerRef.current);
        if (askResolveRef.current) {
          askResolveRef.current([]);
          askResolveRef.current = null;
        }
        if (abortRef.current === local) abortRef.current = null;
        runSessionRef.current = "";
        emit("pet-run", { sessionId, running: false }).catch(() => undefined);
      }
    },
    [ensureSession],
  );

  // 供连续对话控制器调用，始终指向最新实现
  runTurnRef.current = (text, signal) =>
    runRoboAgent(text, { signal, voiceMode: true });

  /** 后台执行请求：不打开主窗口，完成后只在桌宠头上弹气泡 */
  const send = useCallback(
    async (raw: string) => {
      const content = raw.trim();
      if (!content || busyRef.current) return;

      // 兼容原「快速记录」语法：/t 任务、/n 备忘、/p 密钥、/s 或 ? 搜索
      const explicit = /^\/([tnpcs])(?:\s+|$)/i.test(content) || content.startsWith("?");
      const parsed = parseCapture(content);
      if (explicit && parsed.kind !== "chat") {
        setText("");
        setCompose(false);
        setBubble(null);
        if (!parsed.title) return;
        busyRef.current = true;
        setPhase("working");
        try {
          if (parsed.kind === "search") {
            await emit("quick-search", { q: parsed.title });
            setBubble({ text: `已在主窗口搜索「${clip(parsed.title, 18)}」` });
          } else if (parsed.kind === "vault") {
            await api.vaultSave({
              type: "password",
              title: parsed.title,
              fields: [{ key: "password", label: "密码", kind: "password", value: "" }],
              notes: "",
              expires_on: null,
              tags: parsed.tags,
            });
            setBubble({ text: `已保存到保险库：${clip(parsed.title, 18)}` });
          } else {
            await api.quickSave({
              kind: parsed.kind,
              title: parsed.title,
              body: parsed.title,
              priority: parsed.priority,
              due_date: parsed.due_date,
              due_time: parsed.due_time,
              tags: parsed.tags,
            });
            setBubble({
              text: `已记录${parsed.kind === "note" ? "备忘" : "任务"}：${clip(parsed.title, 18)}`,
            });
          }
          emit("data-changed").catch(() => undefined);
        } catch (e) {
          setBubble({ text: e instanceof Error ? e.message : String(e), error: true });
        } finally {
          busyRef.current = false;
          setPhase("idle");
        }
        return;
      }

      const prompt = /^\/c(?:\s+|$)/i.test(content)
        ? content.replace(/^\/c\s*/i, "")
        : content;
      if (!prompt) return;

      busyRef.current = true;
      setText("");
      setCompose(false);
      setBubble(null);
      setVoiceSay("");
      setPhase("working");
      try {
        const { answer } = await runRoboAgent(prompt, {});
        setBubble({ text: answer ? clip(answer) : "已完成" });
      } catch (e) {
        const aborted = e instanceof DOMException && e.name === "AbortError";
        setBubble(
          aborted
            ? { text: "已中断" }
            : { text: e instanceof Error ? e.message : String(e), error: true },
        );
      } finally {
        busyRef.current = false;
        setPhase("idle");
      }
    },
    [runRoboAgent],
  );

  const getController = useCallback(() => {
    if (!voiceCtrlRef.current) {
      voiceCtrlRef.current = new ContinuousVoiceController({
        getSettings: async () => (await api.settings()).settings,
        runTurn: (text, signal) => runTurnRef.current(text, signal),
        onPhase: (phase) => setVoicePhase(phase),
        onSay: (say) => {
          setVoiceSay(say);
          setBubble({ text: say });
        },
        onError: (message) => setBubble({ text: message, error: true }),
      });
    }
    return voiceCtrlRef.current;
  }, []);

  const stopVoiceMode = useCallback(() => {
    voiceCtrlRef.current?.stop();
  }, []);

  const toggleVoiceMode = useCallback(async () => {
    const ctrl = getController();
    if (ctrl.getPhase() !== "off") {
      ctrl.stop();
      return;
    }
    // 连续对话需要可见窗口，避免隐藏窗口的定时器与音频被系统节流
    try {
      const win = getCurrentWindow();
      if (!(await win.isVisible())) {
        voiceWasHidden.current = true;
        await api.petShow();
      }
    } catch {
      /* ignore */
    }
    setMenu(false);
    setCompose(false);
    setBubble(null);
    setVoiceSay("");
    await ctrl.start();
    // 启动失败（未配置 STT / 无麦克风权限）时恢复隐藏
    if (ctrl.getPhase() === "off" && voiceWasHidden.current) {
      voiceWasHidden.current = false;
      getCurrentWindow()
        .hide()
        .catch(() => undefined);
    }
  }, [getController]);

  // 全局快捷键 / 托盘菜单唤醒连续对话
  useEffect(() => {
    let un: (() => void) | undefined;
    listen("voice-toggle", () => {
      void toggleVoiceMode();
    })
      .then((u) => {
        un = u;
      })
      .catch(() => undefined);
    return () => un?.();
  }, [toggleVoiceMode]);

  // 连续对话结束后，原本隐藏的桌宠恢复隐藏
  useEffect(() => {
    if (
      prevVoicePhase.current !== "off" &&
      voicePhase === "off" &&
      voiceWasHidden.current
    ) {
      voiceWasHidden.current = false;
      getCurrentWindow()
        .hide()
        .catch(() => undefined);
    }
    prevVoicePhase.current = voicePhase;
  }, [voicePhase]);

  useEffect(() => {
    return () => voiceCtrlRef.current?.stop();
  }, []);

  const startVoice = async (target: "send" | "input") => {
    voiceCtrlRef.current?.stop();
    voiceTarget.current = target;
    setBubble(null);
    try {
      const { settings } = await api.settings();
      const stt = readSttConfig(settings);
      if (!sttReady(stt)) {
        setBubble({ text: "请先在设置 → AI 服务中配置语音转文字", error: true });
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferred = "audio/webm;codecs=opus";
      const recorder = MediaRecorder.isTypeSupported(preferred)
        ? new MediaRecorder(stream, { mimeType: preferred })
        : new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaRef.current = null;
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        setPhase("transcribing");
        try {
          const said = blob.size ? await transcribeAudio(blob, stt) : "";
          if (!said) throw new Error("没有识别到语音内容");
          if (voiceTarget.current === "input") {
            setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${said}` : said));
            setCompose(true);
            setPhase("idle");
          } else {
            setPhase("idle");
            await send(said);
          }
        } catch (e) {
          setPhase("idle");
          setBubble({ text: e instanceof Error ? e.message : String(e), error: true });
        }
      };
      recorder.start();
      mediaRef.current = { recorder, stream };
      setCompose(target === "input");
      setPhase("recording");
    } catch (e) {
      setPhase("idle");
      setBubble({
        text: `无法访问麦克风：${e instanceof Error ? e.message : String(e)}`,
        error: true,
      });
    }
  };

  const toggleVoice = (target: "send" | "input") => {
    if (phase === "recording") {
      mediaRef.current?.recorder.stop();
      return;
    }
    if (phase === "idle") startVoice(target);
  };

  const openAssistant = async () => {
    setBubble(null);
    try {
      const sessionId = await ensureSession();
      await emit("pet-open-assistant", { sessionId });
    } catch {
      /* ignore */
    }
  };

  const onPetPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    suppressClick.current = false;
    dragRef.current = { sx: e.clientX, sy: e.clientY, dragged: false };
  };

  const onPetPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.dragged) return;
    if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5) {
      d.dragged = true;
      suppressClick.current = true;
      getCurrentWindow().startDragging().catch(() => undefined);
    }
  };

  const onPetPointerUp = () => {
    dragRef.current = null;
  };

  const roboSay = (action: string) => {
    roboRef.current?.contentWindow?.postMessage(action, "*");
  };

  return (
    <div className="pet-stage">
      {menu && (
        <>
          <div
            className="pet-menu-backdrop"
            onClick={() => setMenu(false)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(false);
            }}
          />
          <div className="pet-menu" role="menu">
            <button
              onClick={() => {
                setMenu(false);
                stopVoiceMode();
                setCompose(true);
              }}
            >
              <PenLine size={13} />
              打开输入
            </button>
            <button
              onClick={() => {
                setMenu(false);
                if (voicePhase === "off") void toggleVoiceMode();
                else stopVoiceMode();
              }}
            >
              <Mic size={13} />
              {voicePhase === "off" ? "开始连续对话" : "结束连续对话"}
            </button>
            <button
              onClick={() => {
                setMenu(false);
                roboSay("robo:wave");
              }}
            >
              <Hand size={13} />
              打招呼
            </button>
            <button
              onClick={() => {
                setMenu(false);
                roboSay("robo:spin");
              }}
            >
              <RotateCw size={13} />
              转个圈
            </button>
            <button
              onClick={() => {
                setMenu(false);
                roboSay("robo:love");
              }}
            >
              <Heart size={13} />
              摸摸头
            </button>
            <div className="pet-menu-sep" />
            <button
              className="danger"
              onClick={async () => {
                setMenu(false);
                try {
                  await getCurrentWindow().hide();
                } catch (e) {
                  setBubble({
                    text: `隐藏失败：${e instanceof Error ? e.message : String(e)}`,
                    error: true,
                  });
                }
              }}
            >
              <EyeOff size={13} />
              隐藏桌宠
            </button>
          </div>
        </>
      )}

      {bubble && (
        <div
          className={`pet-bubble${bubble.error ? " error" : ""}`}
          role="button"
          title="点击打开 robo 对话"
          onClick={openAssistant}
        >
          <div className="pet-bubble-head">
            <span className="pet-bubble-dot" />
            {bubble.error
              ? "robo 遇到问题"
              : bubble.options?.length
                ? "robo 想确认"
                : voiceSay
                  ? "robo 说"
                  : "robo 完成了"}
          </div>
          <div className="pet-bubble-text">{bubble.text}</div>
          {bubble.options?.length ? (
            <div className="pet-bubble-options">
              {bubble.options.map((opt) => (
                <button
                  key={opt.value}
                  onClick={(e) => {
                    e.stopPropagation();
                    bubble.onPick?.(opt.value);
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="pet-bubble-hint">
            {bubble.options?.length
              ? "点一个选项继续，或打开 robo 对话补充"
              : bubble.error
                ? "点击打开 robo 对话或检查 AI 服务配置"
                : voiceSay || voicePhase !== "off"
                  ? "详情已写入 robo 会话，点击查看"
                  : "点击查看完整对话"}
          </div>
          <button
            className="pet-bubble-close"
            title="关闭"
            onClick={(e) => {
              e.stopPropagation();
              setBubble(null);
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {compose && (
        <div className="pet-compose">
          {slash && (
            <SlashMenu
              compact
              items={slashList}
              index={slashIndex}
              emptyHint="没有匹配的技能或 MCP"
              onHover={setSlashIndex}
              onPick={pickSlash}
            />
          )}
          <input
            ref={inputRef}
            value={text}
            placeholder="想做什么事，/ 选技能或 MCP"
            title="/ 选择技能或 MCP；/t 任务、/n 备忘、/p 密钥、? 搜索"
            onChange={(e) => {
              const value = e.target.value;
              setText(value);
              const caret = e.target.selectionStart ?? value.length;
              setSlash(detectSlash(value, caret));
            }}
            onClick={(e) => {
              const el = e.currentTarget;
              setSlash(detectSlash(el.value, el.selectionStart ?? el.value.length));
            }}
            onBlur={() => setSlash(null)}
            onKeyDown={(e) => {
              if (slash && slashList.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIndex((i) => (i + 1) % slashList.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIndex((i) => (i - 1 + slashList.length) % slashList.length);
                  return;
                }
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pickSlash(slashList[slashIndex]);
                  return;
                }
                if (e.key === "Tab") {
                  e.preventDefault();
                  pickSlash(slashList[slashIndex]);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setSlash(null);
                  return;
                }
              }
              if (e.key === "Enter") {
                e.preventDefault();
                send(text);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setCompose(false);
                setText("");
                setSlash(null);
              }
            }}
          />
          <button
            className={`pet-compose-mic${phase === "recording" ? " rec" : ""}`}
            title={phase === "recording" ? "停止录音" : "语音输入"}
            onClick={() => toggleVoice("input")}
            disabled={phase === "transcribing" || phase === "working"}
          >
            {phase === "transcribing" ? (
              <Loader2 size={16} className="pet-spin" />
            ) : (
              <Mic size={16} />
            )}
          </button>
          <button
            className="pet-compose-send"
            title="发送"
            disabled={!text.trim() || phase === "working"}
            onClick={() => send(text)}
          >
            {phase === "working" ? (
              <Loader2 size={16} className="pet-spin" />
            ) : (
              <ArrowUp size={17} />
            )}
          </button>
        </div>
      )}

      <div
        className="pet-dock"
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
      >
        {phase === "idle" &&
          hover &&
          !compose &&
          !bubble &&
          !menu &&
          voicePhase === "off" && (
            <div className="pet-toolbar">
              <button
                title="输入"
                onClick={() => {
                  stopVoiceMode();
                  setCompose(true);
                }}
              >
                <PenLine size={17} />
              </button>
              <button title="语音" onClick={() => toggleVoice("send")}>
                <Mic size={17} />
              </button>
            </div>
          )}

        {voicePhase !== "off" && (
          <div className={`pet-status voice ${voicePhase}`}>
            {(voicePhase === "transcribing" || voicePhase === "working") && (
              <Loader2 size={12} className="pet-spin" />
            )}
            {voicePhase === "listening" || voicePhase === "capturing"
              ? "在听…"
              : voicePhase === "transcribing"
                ? "正在转写…"
                : voicePhase === "working"
                  ? "robo 正在处理…"
                  : "正在播报…"}
          </div>
        )}

        {(phase === "working" || phase === "transcribing") && (
          <div className="pet-status">
            <Loader2 size={12} className="pet-spin" />
            {phase === "transcribing" ? "正在转写…" : "robo 正在处理…"}
          </div>
        )}

        {phase === "recording" && (
          <button
            className="pet-status rec"
            title="点击结束录音"
            onClick={() => mediaRef.current?.recorder.stop()}
          >
            <Mic size={12} />
            正在聆听，点这里结束
          </button>
        )}

        <div
          className="pet-figure"
          title="robo"
          onPointerDown={onPetPointerDown}
          onPointerMove={onPetPointerMove}
          onPointerUp={onPetPointerUp}
          onContextMenu={(e) => {
            e.preventDefault();
            stopVoiceMode();
            setBubble(null);
            setCompose(false);
            setMenu(true);
          }}
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            // 气泡打开时，点击桌宠直接关闭气泡
            if (bubble) {
              setBubble(null);
              return;
            }
            roboSay("robo:react");
            if (voicePhase !== "off") return;
            if (phase === "idle") setCompose((v) => !v);
          }}
        >
          <iframe ref={roboRef} className="pet-robo" src={ROBO_SRC} title="robo" />
        </div>
      </div>
    </div>
  );
}
