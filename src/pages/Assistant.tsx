import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  Activity,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  Loader2,
  Mic,
  Plus,
  Send,
  Server,
  Square,
  Trash2,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import {
  readAiModels,
  readSttConfig,
  resolveAiModel,
  sttReady,
  transcribeAudio,
} from "../ai";
import type { AgentSessionRow } from "../types";
import type { StoredMessage, ToolRun } from "../agent/types";
import { buildSystemPrompt } from "../agent/prompt";
import { loadAgentExtensions } from "../agent/extensions";
import { runAgent, setToolAlwaysAllowed } from "../agent/runtime";
import { agentSessionStore } from "../agent/session";
import { runningSessions } from "../agent/running";
import { streamStore } from "../agent/stream";
import { AgentActivity, type ActivityStep } from "../components/AgentActivity";
import { AgentApproval } from "../components/AgentApproval";
import { Confirm } from "../components/Common";
import { Markdown } from "../components/Markdown";
import {
  detectSlash,
  enableSlashItem,
  rankSlashItems,
  SlashMenu,
  useSlashItems,
  type SlashItem,
} from "../components/SlashMenu";

const SUGGESTIONS = [
  "帮我看看今天有哪些没完成的任务",
  "把今天未完成的任务整理成一条备忘",
  "列出最近的文件，并告诉我哪些已失效",
];

const ROBO_SESSION_TITLE = "robo";

const ROBO_SUGGESTIONS = [
  "帮我安排一下今天剩下的时间",
  "整理刚才在桌宠里说的话，写成备忘",
  "看看我最近有哪些快到期的订阅",
];

interface Turn {
  key: string;
  user: StoredMessage;
  steps: ActivityStep[];
  final?: StoredMessage;
}

/** 输入框里已选中的技能 / MCP 标签 */
interface PickedTag {
  id: string;
  kind: "skill" | "mcp";
  name: string;
  hint: string;
}

/** 按会话记住输入框里的插件标签，切换会话或离开页面后回来仍能恢复 */
const sessionPicks = new Map<string, PickedTag[]>();

/** 一轮对话 = 用户消息 + 若干步骤（一次模型响应中的一组工具调用算一步）+ 最终回答 */
function buildTurns(messages: StoredMessage[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;
  for (const m of messages) {
    if (m.role === "user") {
      current = { key: m.id ?? `turn_${turns.length}`, user: m, steps: [] };
      turns.push(current);
      continue;
    }
    if (m.role === "system" || !current) continue;
    if (m.role === "assistant") {
      if (m.tool_calls?.length) {
        current.steps.push({
          key: m.id ?? `step_${current.steps.length}`,
          text: m.content,
          tools: m.tool_calls.map((call) => ({ call })),
        });
      } else {
        current.final = m;
      }
    } else if (m.role === "tool") {
      for (let i = current.steps.length - 1; i >= 0; i--) {
        const slot = current.steps[i].tools.find((t) => t.call.id === m.tool_call_id);
        if (slot) {
          slot.result = m;
          break;
        }
      }
    }
  }
  return turns;
}

/** 按最近更新日期给普通会话分组 */
function sessionDayGroup(updatedAt: string): "today" | "yesterday" | "earlier" {
  const t = new Date(updatedAt).getTime();
  if (Number.isNaN(t)) return "earlier";
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= start) return "today";
  if (t >= start - 86400000) return "yesterday";
  return "earlier";
}

/** 流式文本单独订阅流缓冲，父组件不随 token 重渲染 */
function StreamingBubble() {
  const text = useSyncExternalStore(streamStore.subscribe, streamStore.get);
  if (!text) return null;
  return (
    <div className="agent-msg assistant">
      <div className="chat-bubble assistant">{text}</div>
    </div>
  );
}

export function Assistant({ embedded = false }: { embedded?: boolean }) {
  const settings = useApp((s) => s.settings);
  const toast = useApp((s) => s.toast);
  const openAiServiceSettings = useApp((s) => s.openAiServiceSettings);
  const storedSessionId = useApp((s) => s.agentSessionId);
  const setAgentSessionId = useApp((s) => s.setAgentSessionId);
  const pluginSeed = useApp((s) => s.pluginSeed);
  const clearPluginSeed = useApp((s) => s.clearPluginSeed);

  const [sessions, setSessions] = useState<AgentSessionRow[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState("");
  const [slash, setSlash] = useState<{ start: number; query: string } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [picked, setPicked] = useState<PickedTag[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [approval, setApproval] = useState<{
    run: ToolRun;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [delTarget, setDelTarget] = useState<AgentSessionRow | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<StoredMessage | null>(null);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [modelId, setModelId] = useState<string>(() => {
    try {
      return localStorage.getItem("workbench.agent.model") ?? "";
    } catch {
      return "";
    }
  });
  const [voice, setVoice] = useState<"idle" | "recording" | "transcribing">("idle");
  const [modelOpen, setModelOpen] = useState(false);
  const [folded, setFolded] = useState<Record<string, boolean>>({});

  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const skipLoadRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mediaRef = useRef<{ recorder: MediaRecorder; stream: MediaStream } | null>(null);
  const modelWrapRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const streamBuf = useRef("");
  const streamTimer = useRef(0);
  /** 已处理过的插件带入任务，避免 StrictMode 或重渲染重复新建会话 */
  const seedNonceRef = useRef(0);
  /** 上一次消费的外部会话 id，避免本组件自己切换时被旧值拉回 */
  const storedSessionRef = useRef<string | null>(null);
  /** 收到跨窗口事件时 +1，用于把兜底轮询的退避间隔重置回最短 */
  const pollNudgeRef = useRef(0);
  /** 当前消息快照，供轮询比较是否真的发生变化 */
  const messagesRef = useRef<StoredMessage[]>([]);
  messagesRef.current = messages;

  const modelList = readAiModels(settings);
  const sttConfig = readSttConfig(settings);
  const current = modelList.find((m) => m.id === modelId) ?? resolveAiModel(settings).current;

  // 输入框输入 / 时，列出已安装的技能与 MCP（支持模糊匹配）
  const slashItems = useSlashItems(!!slash);
  const slashList = useMemo(
    () => rankSlashItems(slashItems, slash?.query ?? "", 12),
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
    const caret = inputRef.current?.selectionStart ?? input.length;
    // 移除输入框里的 / 触发词，选中项以标签形式展示
    const next = input.slice(0, slash.start) + input.slice(caret);
    const pos = slash.start;
    setInput(next);
    setPicked((prev) =>
      prev.some((p) => p.id === item.id)
        ? prev
        : [...prev, { id: item.id, kind: item.kind, name: item.name, hint: item.hint }],
    );
    setSlash(null);
    void enableSlashItem(item).catch(() => undefined);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(pos, pos);
    });
  };
  const composeText = () => {
    if (picked.length === 0) return input;
    const prefix = picked.map((p) => p.hint).join("");
    return input.trim() ? `${prefix}\n${input}` : prefix;
  };
  const chooseModel = (id: string) => {
    setModelId(id);
    try {
      localStorage.setItem("workbench.agent.model", id);
    } catch {
      /* ignore */
    }
  };
  const profileName = (settings.profile_name ?? "").trim() || "Damion";
  const activeSession = sessions.find((s) => s.id === sessionId) ?? null;

  /** 切换会话：把当前标签记在当前会话下，并恢复目标会话的标签 */
  const switchTo = (id: string | null) => {
    if (id === sessionId) return;
    if (sessionId) sessionPicks.set(sessionId, picked);
    setPicked(id ? [...(sessionPicks.get(id) ?? [])] : []);
    setSessionId(id);
  };

  // 标签变化时同步到所属会话，保证切走再切回来还在
  useEffect(() => {
    if (!sessionId) return;
    sessionPicks.set(sessionId, picked);
  }, [sessionId, picked]);

  useEffect(() => {
    let alive = true;
    agentSessionStore
      .list()
      .then((list) => {
        if (!alive) return;
        setSessions(list);
        const preferred =
          storedSessionId && list.some((s) => s.id === storedSessionId)
            ? storedSessionId
            : list[0]?.id ?? null;
        setSessionId(preferred);
        setPicked(preferred ? [...(sessionPicks.get(preferred) ?? [])] : []);
        if (preferred) setAgentSessionId(preferred);
      })
      .catch((e) => setError(String(e)))
      .finally(() => {
        if (alive) setLoadingSessions(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setAgentSessionId(sessionId);
    pinnedRef.current = true;
    if (!sessionId) {
      setMessages([]);
      return;
    }
    if (skipLoadRef.current) {
      skipLoadRef.current = false;
      setLoadingMessages(false);
      return;
    }
    let alive = true;
    setLoadingMessages(true);
    agentSessionStore
      .load(sessionId)
      .then((list) => {
        if (alive) setMessages(list.filter((m) => m.role !== "system"));
      })
      .catch((e) => alive && setError(String(e)))
      .finally(() => alive && setLoadingMessages(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // 桌宠在后台写入消息后会广播，这里实时刷新消息与会话列表
  useEffect(() => {
    let alive = true;
    let un: (() => void) | null = null;
    let timer = 0;
    try {
      listen<{ sessionId?: string }>("agent-session-changed", (e) => {
        const sid = e.payload?.sessionId;
        if (!sid) return;
        // 事件已带来最新数据，唤醒兜底轮询并重置退避
        pollNudgeRef.current += 1;
        agentSessionStore
          .list()
          .then((list) => alive && setSessions(list))
          .catch(() => undefined);
        if (sid !== sessionId) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          agentSessionStore
            .load(sid)
            .then((list) => {
              if (alive) setMessages(list.filter((m) => m.role !== "system"));
            })
            .catch(() => undefined);
        }, 160);
      })
        .then((fn) => {
          if (alive) un = fn;
          else fn();
        })
        .catch(() => undefined);
    } catch {
      /* 非 Tauri 环境忽略 */
    }
    return () => {
      alive = false;
      window.clearTimeout(timer);
      un?.();
    };
  }, [sessionId]);

  // 兜底轮询：跨窗口事件可能延迟或丢失。平时按指数退避到 8 秒一次，
  // 收到事件、页面重新可见或数据真的发生变化时立即回到 1 秒。
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    let timer = 0;
    let delay = 1000;
    let seenNudge = pollNudgeRef.current;
    const tick = async () => {
      if (!alive) return;
      if (pollNudgeRef.current !== seenNudge) {
        seenNudge = pollNudgeRef.current;
        delay = 1000;
      }
      if (document.visibilityState === "visible" && !busyRef.current) {
        try {
          const [list, sessionList] = await Promise.all([
            agentSessionStore.load(sessionId),
            agentSessionStore.list(),
          ]);
          if (!alive) return;
          const next = list.filter((m) => m.role !== "system");
          const prev = messagesRef.current;
          if (
            prev.length !== next.length ||
            (prev.length > 0 && prev[prev.length - 1]?.id !== next[next.length - 1]?.id)
          ) {
            setMessages(next);
            delay = 1000;
          }
          setSessions((old) =>
            old.length === sessionList.length &&
            old.every((s, i) => s.id === sessionList[i].id && s.title === sessionList[i].title)
              ? old
              : sessionList,
          );
        } catch {
          /* 轮询失败保持静默，按退避间隔重试 */
        }
      }
      delay = Math.min(Math.round(delay * 1.5), 8000);
      timer = window.setTimeout(tick, delay);
    };
    timer = window.setTimeout(tick, delay);
    const onVisible = () => {
      if (document.visibilityState === "visible") pollNudgeRef.current += 1;
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId]);

  // 从桌宠气泡进入时，切到指定的会话（例如「robo」）
  // 只在外部会话 id 真正变化时处理，避免新建会话后被旧值拉回
  useEffect(() => {
    if (!storedSessionId || loadingSessions) return;
    if (storedSessionRef.current === storedSessionId) return;
    storedSessionRef.current = storedSessionId;
    if (!sessions.some((s) => s.id === storedSessionId)) return;
    if (storedSessionId !== sessionId) switchTo(storedSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedSessionId, loadingSessions, sessions]);

  // 回退后把上一轮输入放回输入框（仅填充，不自动发送）
  useEffect(() => {
    try {
      const draft = sessionStorage.getItem("pw:resume-input");
      if (draft) {
        sessionStorage.removeItem("pw:resume-input");
        setInput(draft);
        window.setTimeout(() => inputRef.current?.focus(), 60);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, busy, approval]);

  const newSession = async (): Promise<string | null> => {
    try {
      const s = await agentSessionStore.create();
      skipLoadRef.current = true;
      if (sessionId) sessionPicks.set(sessionId, picked);
      setSessions((prev) => [s, ...prev]);
      setPicked([...(sessionPicks.get(s.id) ?? [])]);
      setSessionId(s.id);
      setMessages([]);
      return s.id;
    } catch (e) {
      setError(String(e));
      return null;
    }
  };

  // 从插件页点「使用」进入：复用最新的空对话，没有空对话才新建
  useEffect(() => {
    if (!pluginSeed || loadingSessions) return;
    if (seedNonceRef.current === pluginSeed.nonce) return;
    seedNonceRef.current = pluginSeed.nonce;
    clearPluginSeed();
    const { kind, rawId, name } = pluginSeed;
    void (async () => {
      // 以服务端的最新会话顺序为准，避免本地 message_count 过期
      let latest: AgentSessionRow | null = null;
      try {
        const list = await agentSessionStore.list();
        setSessions(list);
        latest = list[0] ?? null;
      } catch {
        latest = sessions[0] ?? null;
      }
      let id: string | null;
      if (latest && latest.message_count === 0) {
        // 最新会话还没发过请求，直接复用它
        if (sessionId !== latest.id) {
          if (sessionId) sessionPicks.set(sessionId, picked);
          skipLoadRef.current = true;
          setSessionId(latest.id);
        }
        setMessages([]);
        id = latest.id;
      } else {
        id = await newSession();
      }
      if (!id) return;
      setPicked([
        {
          id: `${kind}:${rawId}`,
          kind,
          name,
          hint: kind === "skill" ? `使用技能「${name}」：` : `使用 MCP「${name}」：`,
        },
      ]);
      setInput("");
      requestAnimationFrame(() => inputRef.current?.focus());
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginSeed, loadingSessions]);

  /** 合并流式增量，约 80ms 刷一次，避免逐字重渲染整页 */
  const flushStream = () => {
    if (streamTimer.current) {
      window.clearTimeout(streamTimer.current);
      streamTimer.current = 0;
    }
    const chunk = streamBuf.current;
    streamBuf.current = "";
    if (chunk) {
      streamStore.append(chunk);
      // 只有贴着底部时才跟随，向上翻阅时不打扰
      const el = listRef.current;
      if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
    }
  };

  const resetStream = () => {
    streamBuf.current = "";
    if (streamTimer.current) {
      window.clearTimeout(streamTimer.current);
      streamTimer.current = 0;
    }
    streamStore.reset();
  };

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || busyRef.current || loadingMessages) return;
    if (sessionId && runningIds.has(sessionId)) {
      toast("当前会话正在执行，请先停止", "info");
      return;
    }
    busyRef.current = true;
    if (!current || !current.key.trim()) {
      busyRef.current = false;
      toast("尚未配置对话模型，请先在 AI 服务中添加模型并填写 Key", "info", {
        label: "去配置",
        onClick: openAiServiceSettings,
      });
      return;
    }
    let sid = sessionId;
    if (!sid) sid = await newSession();
    if (!sid) {
      busyRef.current = false;
      return;
    }
    runningSessions.begin(sid);

    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    resetStream();
    setError("");
    setInput("");
    setPicked([]);
    pinnedRef.current = true;

    // 本轮开始前做快照，便于整轮回退（失败时不阻断对话）
    let snapshotId: string | undefined;
    try {
      snapshotId = (await api.agentTurnSnapshot()).id;
    } catch {
      /* 无快照时该轮不显示回退入口 */
    }

    let extension: Awaited<ReturnType<typeof loadAgentExtensions>> | null = null;
    try {
      extension = await loadAgentExtensions();
    } catch {
      /* 插件加载失败时退回内置工具 */
    }

    try {
      await runAgent({
        systemPrompt: buildSystemPrompt(profileName, extension?.promptSuffix ?? ""),
        history: messages,
        text,
        model: current,
        signal: controller.signal,
        tools: extension?.tools,
        turnMeta: snapshotId ? { snapshot: snapshotId } : undefined,
        callbacks: {
          onDelta: (t) => {
            streamBuf.current += t;
            if (!streamTimer.current) {
              streamTimer.current = window.setTimeout(flushStream, 80);
            }
          },
          onMessage: (message) => {
            setMessages((prev) => [...prev, message]);
            resetStream();
            agentSessionStore
              .append(sid as string, message)
              .then((res) => {
                if (res?.title) {
                  setSessions((prev) =>
                    prev.map((s) => (s.id === sid ? { ...s, title: res.title as string } : s)),
                  );
                }
              })
              .catch(() => undefined);
          },
          onApproval: (run) =>
            new Promise<boolean>((resolve) => {
              setApproval({ run, resolve });
            }),
        },
      });
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === "AbortError";
      if (!aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      abortRef.current = null;
      busyRef.current = false;
      if (sid) runningSessions.end(sid);
      setBusy(false);
      resetStream();
      setApproval(null);
      agentSessionStore.list().then(setSessions).catch(() => undefined);
      inputRef.current?.focus();
    }
  };

  const stop = () => {
    // 本地执行：直接中断
    if (busyRef.current) {
      abortRef.current?.abort();
      if (approval) {
        const cur = approval;
        setApproval(null);
        cur.resolve(false);
      }
      toast("已停止", "info");
      return;
    }
    if (!sessionId || !runningIds.has(sessionId)) return;
    // 只有 robo 会话可能在桌宠窗口里执行
    const title = sessions.find((s) => s.id === sessionId)?.title ?? "";
    if (title !== ROBO_SESSION_TITLE) {
      runningSessions.end(sessionId);
      toast("已停止", "info");
      return;
    }
    // 桌宠窗口执行：通知它中断
    emit("pet-stop", { sessionId }).catch(() => undefined);
    toast("正在停止桌宠任务…", "info");
    // 兜底：桌宠未在短时间内响应时，清掉本地执行状态，避免按钮点了没反应
    window.setTimeout(() => {
      if (runningSessions.get().has(sessionId)) {
        runningSessions.end(sessionId);
      }
    }, 3000);
  };

  const startVoice = async () => {
    if (!sttReady(sttConfig)) {
      toast("请先在 AI 服务 → 语音转文字中配置接口、模型与 Key", "info", {
        label: "去配置",
        onClick: openAiServiceSettings,
      });
      return;
    }
    try {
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
        if (!blob.size) {
          setVoice("idle");
          return;
        }
        setVoice("transcribing");
        try {
          const text = await transcribeAudio(blob, sttConfig);
          setInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text));
          requestAnimationFrame(() => inputRef.current?.focus());
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setVoice("idle");
        }
      };
      recorder.start();
      mediaRef.current = { recorder, stream };
      setVoice("recording");
    } catch (e) {
      toast(
        `无法访问麦克风：${e instanceof Error ? e.message : String(e)}`,
        "error",
      );
    }
  };

  const toggleVoice = () => {
    if (voice === "recording") {
      mediaRef.current?.recorder.stop();
      return;
    }
    if (voice === "idle") startVoice();
  };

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

  useEffect(() => {
    if (!modelOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!modelWrapRef.current?.contains(e.target as Node)) setModelOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModelOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [modelOpen]);

  useEffect(() => {
    if (busy) setModelOpen(false);
  }, [busy]);

  const decide = (allow: boolean, always: boolean) => {
    if (!approval) return;
    if (allow && always) setToolAlwaysAllowed(approval.run.name);
    const cur = approval;
    setApproval(null);
    cur.resolve(allow);
  };

  const copyMessage = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast("已复制", "success");
    } catch {
      toast("复制失败，请检查剪贴板权限", "error");
    }
  };

  const rollbackTurn = async () => {
    const target = rollbackTarget;
    const snapshot = target?.meta?.snapshot;
    if (!snapshot) return;
    setRollbackBusy(true);
    try {
      await api.agentTurnRollback(snapshot);
      toast("已回退到该消息之前", "success");
      // 刷新页面以加载回退后的数据，同时记住当前界面、会话与待恢复的输入
      try {
        sessionStorage.setItem("pw:resume-view", "chat");
        if (sessionId) sessionStorage.setItem("pw:resume-session", sessionId);
        sessionStorage.setItem("pw:resume-input", target.content);
      } catch {
        /* ignore */
      }
      window.setTimeout(() => window.location.reload(), 300);
    } catch (e) {
      toast(`回退失败：${e instanceof Error ? e.message : String(e)}`, "error");
      setRollbackBusy(false);
    }
  };

  const clearSession = async () => {
    if (!sessionId || busyRef.current) return;
    try {
      await agentSessionStore.clear(sessionId);
      setMessages([]);
      agentSessionStore.list().then(setSessions).catch(() => undefined);
    } catch (e) {
      setError(String(e));
    }
  };

  const commitRename = async (id: string) => {    const title = titleDraft.trim();
    setEditingId(null);
    if (!title) return;
    try {
      await agentSessionStore.rename(id, title);
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)));
    } catch (e) {
      setError(String(e));
    }
  };

  const removeSession = async () => {
    if (!delTarget || busyRef.current) return;
    try {
      await agentSessionStore.remove(delTarget.id);
      const next = sessions.filter((s) => s.id !== delTarget.id);
      setSessions(next);
      if (sessionId === delTarget.id) {
        const fallback = next[0]?.id ?? null;
        switchTo(fallback);
        sessionPicks.delete(delTarget.id);
        setMessages([]);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setDelTarget(null);
    }
  };

  const turns = useMemo(() => buildTurns(messages), [messages]);
  const isRobo = activeSession?.title === "robo";
  const toolCount = messages.filter((m) => m.role === "tool").length;
  const hasStream = useSyncExternalStore(streamStore.subscribe, () => streamStore.get().length > 0);
  const runningIds = useSyncExternalStore(runningSessions.subscribe, runningSessions.get);
  // 本窗口或桌宠窗口正在跑同一个会话，都算“思考中”
  const sessionRunning = busy || (sessionId ? runningIds.has(sessionId) : false);
  const statusText = approval
    ? "等待确认"
    : sessionRunning
      ? hasStream
        ? "生成中"
        : "执行中"
      : "空闲";

  const roboSession = sessions.find((s) => s.title === "robo") ?? null;
  const groups = useMemo(() => {
    const buckets: { key: string; label: string; items: AgentSessionRow[] }[] = [
      { key: "today", label: "今天", items: [] },
      { key: "yesterday", label: "昨天", items: [] },
      { key: "earlier", label: "更早", items: [] },
    ];
    const byKey = new Map(buckets.map((b) => [b.key, b]));
    for (const s of sessions) {
      if (s.title === "robo") continue;
      byKey.get(sessionDayGroup(s.updated_at))!.items.push(s);
    }
    return buckets.filter((b) => b.items.length > 0);
  }, [sessions]);

  const renderSession = (s: AgentSessionRow) => (
    <div
      key={s.id}
      className={`agent-session-item ${s.id === sessionId ? "on" : ""}${
        s.title === "robo" ? " robo" : ""
      }`}
      onClick={() => {
        if (busy || s.id === sessionId) return;
        switchTo(s.id);
      }}
      onDoubleClick={() => {
        setEditingId(s.id);
        setTitleDraft(s.title);
      }}
    >
      {editingId === s.id ? (
        <input
          className="agent-session-input"
          value={titleDraft}
          autoFocus
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => commitRename(s.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename(s.id);
            if (e.key === "Escape") setEditingId(null);
          }}
        />
      ) : (
        <>
          {runningIds.has(s.id) && (
            <Loader2 size={12} className="tool-spin agent-session-spin" />
          )}
          <span className="agent-session-title">{s.title}</span>
        </>
      )}
      <button
        className="agent-session-del"
        title="删除会话"
        onClick={(e) => {
          e.stopPropagation();
          setDelTarget(s);
        }}
      >
        <Trash2 size={12} />
      </button>
    </div>
  );

  return (
    <div className={`page assistant-page${embedded ? " embedded" : ""}`}>
      {!embedded && (
        <div className="page-head">
        <div>
          <h1>助手</h1>
        </div>
        <div className="spacer" />
        {sessionRunning && (
          <button className="icon-btn muted-btn" title="停止" onClick={stop}>
            <Square size={14} />
          </button>
        )}
        <button
          className="icon-btn muted-btn"
          title="清空当前会话"
          onClick={clearSession}
          disabled={!sessionId || busy}
        >
          <Eraser size={15} />
        </button>
        </div>
      )}

      <div className="page-body agent-page-body">
        <div className="agent-body">
          <aside className="agent-sessions">
            <div className="agent-sessions-head">
              <span>会话</span>
              <button
                className="icon-btn"
                title="新建会话"
                onClick={() => {
                  if (busy) return;
                  void newSession();
                }}
                disabled={busy}
              >
                <Plus size={14} />
              </button>
            </div>
            <div className="agent-session-list">
              {sessions.length === 0 && <div className="agent-session-empty">还没有会话</div>}
              {/* robo 固定在第一行 */}
              {roboSession && renderSession(roboSession)}
              {groups.map((g) => {
                const closed = !!folded[g.key];
                return (
                  <div key={g.key} className="agent-session-group">
                    <button
                      className="agent-session-group-head"
                      onClick={() => setFolded((prev) => ({ ...prev, [g.key]: !closed }))}
                    >
                      <ChevronDown size={12} className={closed ? "closed" : ""} />
                      <span>{g.label}</span>
                      <span className="agent-session-group-count">{g.items.length}</span>
                    </button>
                    {!closed && g.items.map(renderSession)}
                  </div>
                );
              })}
            </div>
          </aside>

          <section className="agent-main">
            <div
              className={`agent-messages${isRobo ? " robo" : ""}${turns.length > 40 ? " long" : ""}`}
              ref={listRef}
              onScroll={() => {
                const el = listRef.current;
                if (!el) return;
                pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
              }}
            >
              {!loadingMessages && messages.length === 0 && !busy && (
                <div className="chat-empty">
                  <div className="chat-empty-title">{isRobo ? "robo 在这里" : "让助手帮你动手"}</div>
                  <div className="chat-empty-sub">
                    {isRobo
                      ? "桌宠上的快捷对话都会汇总到这个会话，你可以继续在这里追问或补充细节。"
                      : "它可以直接创建任务、整理备忘、查询表格与文件，也能打开应用和执行命令（危险操作会先征求同意）。"}
                  </div>
                  <div className="agent-suggestions">
                    {(isRobo ? ROBO_SUGGESTIONS : SUGGESTIONS).map((s) => (
                      <button key={s} className="agent-suggestion" onClick={() => send(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map((turn, index) => {
                const isLast = index === turns.length - 1;
                const running = sessionRunning && isLast;
                return (
                  <div key={turn.key} className="agent-turn">
                    <div className="agent-msg user">
                      <div className="chat-bubble user">{turn.user.content}</div>
                      <div className="agent-msg-tools">
                        <button
                          className="agent-msg-tool"
                          title="复制"
                          onClick={() => copyMessage(turn.user.content)}
                        >
                          <Copy size={12} />
                        </button>
                        {turn.user.meta?.snapshot && (
                          <button
                            className="agent-msg-tool"
                            title="回退到此消息之前"
                            disabled={busy || sessionRunning}
                            onClick={() => setRollbackTarget(turn.user)}
                          >
                            <Undo2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                    {(turn.steps.length > 0 || running) && (
                      <AgentActivity
                        steps={turn.steps}
                        running={running}
                        approvalId={approval?.run.id}
                      />
                    )}
                    {turn.final && (
                      <div className="agent-msg assistant">
                        <div className={`chat-bubble assistant${turn.final.content ? "" : " typing"}`}>
                          {turn.final.content ? (
                            <Markdown text={turn.final.content} />
                          ) : (
                            "（模型未返回内容）"
                          )}
                        </div>
                      </div>
                    )}
                    {running && !turn.final && <StreamingBubble />}
                  </div>
                );
              })}

              {error && (
                <div className="notice danger">
                  <span>{error}</span>
                  <a style={{ marginLeft: 8, cursor: "pointer" }} onClick={() => setError("")}>
                    知道了
                  </a>
                </div>
              )}
            </div>

            {approval && (
              <AgentApproval run={approval.run} onDecide={decide} />
            )}

            <div className="agent-composer">
              {slash && (
                <SlashMenu
                  items={slashList}
                  index={slashIndex}
                  emptyHint="没有匹配的技能或 MCP，请先在插件页安装"
                  onHover={setSlashIndex}
                  onPick={pickSlash}
                />
              )}
              <div className="composer-input">
                {picked.map((p) => (
                  <span key={p.id} className={`composer-tag ${p.kind}`}>
                    {p.kind === "skill" ? <Wand2 size={12} /> : <Server size={12} />}
                    <span className="composer-tag-name">{p.name}</span>
                    <button
                      type="button"
                      title="移除"
                      onClick={() => setPicked((prev) => prev.filter((x) => x.id !== p.id))}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                <textarea
                ref={inputRef}
                rows={1}
                placeholder="让助手做点什么，输入 / 选择技能或 MCP，Enter 发送，Shift+Enter 换行"
                value={input}
                onChange={(e) => {
                  const value = e.target.value;
                  setInput(value);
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
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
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
                      setSlash(null);
                      return;
                    }
                  }
                  if (sessionRunning) return;
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(composeText());
                  }
                }}
              />
              </div>
              <div className="agent-composer-bar">
                <button
                  className={`icon-btn mic-btn ${voice}`}
                  title={
                    voice === "recording"
                      ? "点击停止录音"
                      : voice === "transcribing"
                        ? "正在转写…"
                        : "语音输入"
                  }
                  onClick={toggleVoice}
                  disabled={busy || voice === "transcribing"}
                >
                  {voice === "transcribing" ? (
                    <Loader2 size={15} className="tool-spin" />
                  ) : (
                    <Mic size={15} />
                  )}
                </button>
                {voice === "recording" && <span className="composer-hint">正在录音，点击麦克风结束</span>}
                {modelList.length > 0 ? (
                  <div className="composer-model-wrap" ref={modelWrapRef}>
                    <button
                      className="composer-model-btn"
                      onClick={() => setModelOpen((v) => !v)}
                      disabled={busy}
                      title="切换本次对话使用的模型"
                    >
                      <span className="cm-name">{current?.model || "选择模型"}</span>
                      <ChevronDown size={12} className={modelOpen ? "up" : ""} />
                    </button>
                    {modelOpen && (
                      <div className="model-menu">
                        <div className="model-menu-title">选择模型</div>
                        {modelList.map((m) => (
                          <button
                            key={m.id}
                            className={`model-item${m.id === current?.id ? " on" : ""}`}
                            onClick={() => {
                              chooseModel(m.id);
                              setModelOpen(false);
                            }}
                          >
                            <span className="mi-text">
                              <span className="mi-name">{m.model || "未填写模型"}</span>
                              <span className="mi-id">{m.name}</span>
                            </span>
                            {m.id === current?.id && <Check size={13} />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="composer-model-empty">未配置模型</span>
                )}
                {sessionRunning ? (
                  <button className="chat-send stop" onClick={stop} title="停止">
                    <Square size={13} />
                  </button>
                ) : (
                  <button
                    className="chat-send"
                    onClick={() => send(composeText())}
                    disabled={!input.trim() && picked.length === 0}
                  >
                    <Send size={15} />
                  </button>
                )}
              </div>
            </div>
          </section>

          {!embedded && (
            <aside className="agent-rail">
              <div className="agent-rail-block">
                <div className="agent-rail-title">
                  <Activity size={13} />
                  运行状态
                </div>
                <div className={`agent-status ${sessionRunning ? "busy" : ""}`}>{statusText}</div>
                <div className="agent-rail-sub">已执行工具 {toolCount} 次</div>
              </div>
              <div className="agent-rail-block">
                <div className="agent-rail-title">当前会话</div>
                <div className="agent-rail-sub">{activeSession?.title ?? "未选择"}</div>
                <div className="agent-rail-sub">
                  {messages.filter((m) => m.role === "user").length} 轮对话
                </div>
              </div>
              <div className="agent-rail-tip">
                危险操作会在执行前询问；勾选「始终允许」后可在本机记住该工具。
              </div>
            </aside>
          )}
        </div>
      </div>

      {delTarget && (
        <Confirm
          title="删除会话"
          message={`确定删除「${delTarget.title}」及其全部消息？此操作不可恢复。`}
          confirmText="删除"
          danger
          onConfirm={removeSession}
          onClose={() => setDelTarget(null)}
        />
      )}

      {rollbackTarget && (
        <Confirm
          title="回退这一轮对话？"
          message={`将恢复到发送「${rollbackTarget.content.slice(0, 40)}${
            rollbackTarget.content.length > 40 ? "…" : ""
          }」之前的状态：工作台数据、技能与插件配置、对话记录都会回退，之后的对话将被删除。通过命令或 MCP 在外部产生的改动可能无法恢复。`}
          confirmText={rollbackBusy ? "回退中…" : "确认回退"}
          danger
          onConfirm={rollbackTurn}
          onClose={() => {
            if (!rollbackBusy) setRollbackTarget(null);
          }}
        />
      )}
    </div>
  );
}
