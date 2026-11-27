import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  AlarmClock,
  ArrowRight,
  Bell,
  Check,
  CheckSquare,
  ClipboardList,
  FolderOpen,
  KeyRound,
  Lock,
  MoreHorizontal,
  Plus,
  RotateCcw,
  StickyNote,
  Table2,
  Tag as TagIcon,
  Target,
  TrendingUp,
  Unlock,
  UserRound,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api } from "../api";
import { useApp } from "../store";
import type { DashboardData, Tag, View } from "../types";
import { daysLabel, relativeTime, todayStr } from "../utils";
import { Empty, ErrorState } from "../components/Common";

const COLS = 12;
const ROW_H = 64;
const ROW_MIN = 46;
const ROW_MAX = 82;
const GAP = 16;
const LAYOUT_KEY = "workbench.dashboard.layout.v4";

type CardId = "profile" | "chart" | "revenue" | "tasks" | "receipt" | "tags" | "notes" | "vault";
type Pos = { c: number; r: number; w: number; h: number };

const DEFAULT_LAYOUT: Record<CardId, Pos> = {
  profile: { c: 0, r: 0, w: 4, h: 3 },
  chart: { c: 4, r: 0, w: 8, h: 3 },
  revenue: { c: 0, r: 3, w: 3, h: 3 },
  tasks: { c: 3, r: 3, w: 5, h: 3 },
  receipt: { c: 8, r: 3, w: 4, h: 3 },
  tags: { c: 0, r: 6, w: 4, h: 3 },
  vault: { c: 4, r: 6, w: 4, h: 3 },
  notes: { c: 8, r: 6, w: 4, h: 3 },
};

const CARD_ORDER: CardId[] = ["profile", "chart", "revenue", "tasks", "receipt", "tags", "vault", "notes"];

const MIN_SIZE: Record<CardId, { w: number; h: number }> = {
  profile: { w: 3, h: 3 },
  chart: { w: 5, h: 3 },
  revenue: { w: 3, h: 3 },
  tasks: { w: 4, h: 3 },
  receipt: { w: 3, h: 3 },
  tags: { w: 2, h: 3 },
  notes: { w: 3, h: 3 },
  vault: { w: 3, h: 3 },
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function loadLayout(): Record<CardId, Pos> {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (!raw) return DEFAULT_LAYOUT;
    const saved = JSON.parse(raw) as Partial<Record<CardId, Pos>>;
    const out = { ...DEFAULT_LAYOUT };
    (Object.keys(DEFAULT_LAYOUT) as CardId[]).forEach((id) => {
      const p = saved[id];
      if (!p) return;
      const min = MIN_SIZE[id];
      const w = clamp(Math.round(p.w), min.w, COLS);
      out[id] = {
        c: clamp(Math.round(p.c), 0, COLS - w),
        r: Math.max(0, Math.round(p.r)),
        w,
        h: clamp(Math.round(p.h), min.h, 20),
      };
    });
    return out;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

type Layout = Record<CardId, Pos>;

function overlaps(a: Pos, b: Pos) {
  return !(a.c + a.w <= b.c || b.c + b.w <= a.c || a.r + a.h <= b.r || b.r + b.h <= a.r);
}

function sameLayout(a: Layout, b: Layout) {
  return (Object.keys(a) as CardId[]).every((id) => {
    const p = a[id];
    const q = b[id];
    if (!p || !q) return false;
    return p.c === q.c && p.r === q.r && p.w === q.w && p.h === q.h;
  });
}

/** 便当盒式紧凑排布：固定当前拖动卡片，其余卡片从顶部寻找空位自动补位 */
function reflow(base: Layout, activeId: CardId): Layout {
  const out = {} as Layout;
  const placed: Pos[] = [];
  out[activeId] = { ...base[activeId] };
  placed.push(out[activeId]);

  const rest = (Object.keys(base) as CardId[])
    .filter((id) => id !== activeId)
    .sort((a, b) => base[a].r - base[b].r || base[a].c - base[b].c);

  for (const id of rest) {
    const p = { ...base[id] };
    let r = 0;
    while (placed.some((q) => overlaps({ ...p, r }, q))) r += 1;
    out[id] = { ...p, r };
    placed.push(out[id]);
  }
  return out;
}

type DragState = {
  id: CardId;
  mode: "move" | "resize";
  sx: number;
  sy: number;
  start: Pos;
  px: { x: number; y: number; w: number; h: number };
  colW: number;
  rowH: number;
  base: Layout;
};

/* ---------- 迷你折线图 ---------- */
function WeeklyChart({ data }: { data: DashboardData["weekly"] }) {
  const W = 600;
  const H = 160;
  const padTop = 12;
  const padBottom = 8;
  const max = Math.max(3, ...data.map((d) => Math.max(d.done, d.created)));
  const stepX = data.length > 1 ? W / (data.length - 1) : 0;
  const y = (v: number) => padTop + (H - padTop - padBottom) * (1 - v / max);
  const points = (key: "done" | "created") =>
    data.map((d, i) => `${i * stepX},${y(d[key])}`).join(" ");
  const areaOf = (key: "done" | "created") => {
    if (data.length === 0) return "";
    const pts = data.map((d, i) => `${i * stepX},${y(d[key])}`).join(" L");
    return `M0,${H - padBottom} L${pts} L${(data.length - 1) * stepX},${H - padBottom} Z`;
  };
  const area = areaOf("done");
  const areaWarm = areaOf("created");
  // 蓝色区域上方的范围，用于裁剪黄色区域，重叠部分只保留蓝色
  const aboveDone = (() => {
    if (data.length === 0) return "";
    const pts = data.map((d, i) => `${i * stepX},${y(d.done)}`).join(" L");
    return `M0,0 L${pts} L${W},0 Z`;
  })();

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id="dashArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#5b6cff" stopOpacity="0.26" />
          <stop offset="100%" stopColor="#5b6cff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="dashAreaWarm" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffb066" stopOpacity="0.2" />
          <stop offset="100%" stopColor="#ffb066" stopOpacity="0" />
        </linearGradient>
        <clipPath id="dashReveal">
          <rect x="-4" y="-8" width={W + 8} height={H + 16}>
            <animate
              attributeName="width"
              from="0"
              to={W + 8}
              dur="1.1s"
              begin="0.05s"
              fill="freeze"
              calcMode="spline"
              keyTimes="0;1"
              keySplines="0.3 0.7 0.3 1"
            />
          </rect>
        </clipPath>
        <clipPath id="dashAboveDone">
          <path d={aboveDone} />
        </clipPath>
      </defs>
      {[0.25, 0.5, 0.75].map((t) => (
        <line
          key={t}
          x1="0"
          x2={W}
          y1={y(max * t)}
          y2={y(max * t)}
          stroke="rgba(23,27,44,0.07)"
          strokeDasharray="4 8"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path
        className="chart-area"
        d={areaWarm}
        fill="url(#dashAreaWarm)"
        clipPath="url(#dashAboveDone)"
      />
      <path className="chart-area" d={area} fill="url(#dashArea)" />
      <g clipPath="url(#dashReveal)">
        <polyline
          points={points("created")}
          fill="none"
          stroke="#ffb066"
          strokeWidth="2.2"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={points("done")}
          fill="none"
          stroke="#5b6cff"
          strokeWidth="2.4"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </svg>
  );
}

/* ---------- 完成率圆环 ---------- */
function Donut({ value }: { value: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <svg className="donut" viewBox="0 0 64 64">
      <defs>
        <linearGradient id="donutGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7c89ff" />
          <stop offset="100%" stopColor="#4a5af0" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r={r} fill="none" stroke="rgba(23,27,44,0.08)" strokeWidth="7" />
      <circle
        className="donut-arc"
        cx="32"
        cy="32"
        r={r}
        fill="none"
        stroke="url(#donutGrad)"
        strokeWidth="7"
        strokeLinecap="round"
        strokeDasharray={`${(c * value) / 100} ${c}`}
        transform="rotate(-90 32 32)"
      />
      <text x="32" y="36" textAnchor="middle" fontSize="12" fontWeight="650" style={{ fill: "var(--ink)" }}>
        {value}%
      </text>
    </svg>
  );
}

/* ---------- 数字滚动 ---------- */
function CountUp({ value, suffix }: { value: number; suffix?: ReactNode }) {
  const [shown, setShown] = useState(0);

  useEffect(() => {
    const dur = 700;
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / dur);
      setShown(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return (
    <>
      {shown}
      {suffix}
    </>
  );
}

export function Dashboard({ unread = 0 }: { unread?: number }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [range, setRange] = useState(7);
  const versions = useApp((s) => s.versions);
  const bump = useApp((s) => s.bump);
  const setView = useApp((s) => s.setView);
  const setResourceSeed = useApp((s) => s.setResourceSeed);
  const setActiveNoteId = useApp((s) => s.setActiveNoteId);
  const setFocusTaskId = useApp((s) => s.setFocusTaskId);
  const setFocusTag = useApp((s) => s.setFocusTag);
  const vault = useApp((s) => s.vault);
  const toast = useApp((s) => s.toast);
  const settings = useApp((s) => s.settings);
  const profileName = (settings.profile_name ?? "").trim() || "Damion";
  const profileTitle = (settings.profile_title ?? "").trim() || "本地账户";
  const avatarPath = settings.profile_avatar ?? "";

  const canvasRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const statsRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const dragIdRef = useRef<CardId | null>(null);
  const slotRefs = useRef<Partial<Record<CardId, HTMLDivElement | null>>>({});
  const rafRef = useRef(0);
  const pointRef = useRef<{ x: number; y: number } | null>(null);
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [rowH, setRowH] = useState(ROW_H);
  const [colW, setColW] = useState(0);
  const [dragId, setDragId] = useState<CardId | null>(null);
  const [menuFor, setMenuFor] = useState<CardId | null>(null);
  const [addingTask, setAddingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [overTaskId, setOverTaskId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const addTaskRef = useRef<HTMLInputElement>(null);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  // 布局变更统一走这里，保证 ref 与 React 状态同步
  const commit = (next: Layout) => {
    if (sameLayout(layoutRef.current, next)) return;
    layoutRef.current = next;
    setLayout(next);
  };

  const persist = (next: Layout) => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  // 让默认磁贴正好铺满可视区域，避免出现半截卡片
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      const cur = layoutRef.current;
      const rows = Math.max(
        ...(Object.keys(cur) as CardId[]).map((id) => cur[id].r + cur[id].h),
        1,
      );
      const avail =
        el.clientHeight - 26 - (statsRef.current ? statsRef.current.offsetHeight + 12 : 0);
      setRowH(clamp(Math.floor((avail - GAP * (rows - 1)) / rows), ROW_MIN, ROW_MAX));
      setColW((el.clientWidth - GAP * (COLS - 1)) / COLS);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layoutVersion, data]);

  // 磁贴绝对定位（transform 驱动，带过渡动画），拖动中的那张由指针实时接管
  useLayoutEffect(() => {
    if (colW <= 0) return;
    (Object.keys(layout) as CardId[]).forEach((id) => {
      if (dragIdRef.current === id) return;
      const el = slotRefs.current[id];
      if (!el) return;
      const p = layout[id];
      el.style.transform = `translate3d(${p.c * (colW + GAP)}px, ${p.r * (rowH + GAP)}px, 0)`;
      el.style.width = `${p.w * colW + (p.w - 1) * GAP}px`;
      el.style.height = `${p.h * rowH + (p.h - 1) * GAP}px`;
    });
    // dragId 变更时也要校正一次：松手后把浮动的卡片吸附回网格
  }, [layout, colW, rowH, dragId]);

  useEffect(() => {
    let alive = true;
    api
      .dashboard(range)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setLoadError("");
      })
      .catch((e) => {
        if (alive) setLoadError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [versions, range, reloadNonce]);

  useEffect(() => {
    api
      .tags()
      .then(setTags)
      .catch(() => {
        /* 标签仅用于筛选，失败不影响主内容 */
      });
  }, [versions]);

  useEffect(() => {
    if (!menuFor) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".card-menu-wrap")) setMenuFor(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuFor]);

  const toggle = async (id: string, done: boolean) => {
    try {
      await api.taskToggle(id, done);
      bump("tasks");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const createInlineTask = async () => {
    const title = newTaskTitle.trim();
    if (!title) return;
    try {
      await api.taskCreate({ title, due_date: todayStr(), status: "todo" });
      setNewTaskTitle("");
      bump("tasks");
      requestAnimationFrame(() => addTaskRef.current?.focus());
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const dropTask = async (targetId: string) => {
    const source = dragTaskId;
    setDragTaskId(null);
    setOverTaskId(null);
    if (!source || source === targetId || !data) return;
    const undone = data.today_tasks.filter((t) => t.status !== "done");
    const done = data.today_tasks.filter((t) => t.status === "done");
    const from = undone.findIndex((t) => t.id === source);
    const to = undone.findIndex((t) => t.id === targetId);
    if (from < 0 || to < 0) return;
    const next = [...undone];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    const idx = next.findIndex((t) => t.id === source);
    const prev = next[idx - 1];
    const after = next[idx + 1];
    if (!prev && !after) return;
    const sortOrder = !prev
      ? after.sort_order - 1
      : !after
        ? prev.sort_order + 1
        : (prev.sort_order + after.sort_order) / 2;
    setData({ ...data, today_tasks: [...next, ...done] });
    try {
      await api.taskReorder(source, sortOrder);
    } catch (e) {
      toast(String(e), "error");
      bump("tasks");
    }
  };

  const startDrag = (id: CardId, mode: "move" | "resize") => (e: ReactPointerEvent) => {
    if (window.innerWidth < 900) return;
    if ((e.target as HTMLElement).closest(".card-menu-wrap, select, .seg")) return;
    if (e.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cw = (canvas.getBoundingClientRect().width - GAP * (COLS - 1)) / COLS;
    const p = layout[id];
    dragRef.current = {
      id,
      mode,
      sx: e.clientX,
      sy: e.clientY,
      start: { ...p },
      px: {
        x: p.c * (cw + GAP),
        y: p.r * (rowH + GAP),
        w: p.w * cw + (p.w - 1) * GAP,
        h: p.h * rowH + (p.h - 1) * GAP,
      },
      colW: cw,
      rowH,
      base: { ...layoutRef.current },
    };
    dragIdRef.current = id;
    setDragId(id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  // 指针位置 → 拖动卡片实时位置 + 吸附后的便当盒布局
  const applyDrag = (clientX: number, clientY: number) => {
    const d = dragRef.current;
    if (!d) return;
    const canvas = canvasRef.current;
    const el = slotRefs.current[d.id];
    const min = MIN_SIZE[d.id];

    let box: { x: number; y: number; w: number; h: number };
    let pos: Pos;

    if (d.mode === "move") {
      const maxX = canvas ? Math.max(0, canvas.clientWidth - d.px.w) : Number.MAX_SAFE_INTEGER;
      const x = clamp(d.px.x + (clientX - d.sx), 0, maxX);
      const y = Math.max(0, d.px.y + (clientY - d.sy));
      box = { x, y, w: d.px.w, h: d.px.h };
      pos = {
        ...d.start,
        c: clamp(Math.round(x / (d.colW + GAP)), 0, COLS - d.start.w),
        r: Math.max(0, Math.round(y / (d.rowH + GAP))),
      };
    } else {
      const minW = min.w * d.colW + (min.w - 1) * GAP;
      const minH = min.h * d.rowH + (min.h - 1) * GAP;
      const maxW = canvas ? Math.max(minW, canvas.clientWidth - d.px.x) : Number.MAX_SAFE_INTEGER;
      const w = clamp(d.px.w + (clientX - d.sx), minW, maxW);
      const h = Math.max(minH, d.px.h + (clientY - d.sy));
      box = { ...d.px, w, h };
      pos = {
        ...d.start,
        w: clamp(Math.round((w + GAP) / (d.colW + GAP)), min.w, COLS - d.start.c),
        h: clamp(Math.round((h + GAP) / (d.rowH + GAP)), min.h, 20),
      };
    }

    if (el) {
      el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
      el.style.width = `${box.w}px`;
      el.style.height = `${box.h}px`;
    }
    commit(reflow({ ...d.base, [d.id]: pos }, d.id));
  };

  const onDragMove = (e: ReactPointerEvent) => {
    if (!dragRef.current) return;
    pointRef.current = { x: e.clientX, y: e.clientY };
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const pt = pointRef.current;
      if (pt) applyDrag(pt.x, pt.y);
    });
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const pt = pointRef.current;
    if (pt) applyDrag(pt.x, pt.y);
    dragRef.current = null;
    dragIdRef.current = null;
    pointRef.current = null;
    setDragId(null);
    persist(layoutRef.current);
    setLayoutVersion((v) => v + 1);
  };

  const resetCard = (id: CardId) => {
    const next = reflow({ ...layoutRef.current, [id]: { ...DEFAULT_LAYOUT[id] } }, id);
    commit(next);
    persist(next);
    setLayoutVersion((v) => v + 1);
  };

  const resetLayout = () => {
    const next = JSON.parse(JSON.stringify(DEFAULT_LAYOUT)) as Layout;
    commit(next);
    persist(next);
    setLayoutVersion((v) => v + 1);
    toast("已恢复默认布局", "info");
  };

  const now = new Date();
  const greeting = now.getHours() < 6 ? "夜深了" : now.getHours() < 12 ? "早上好" : now.getHours() < 18 ? "下午好" : "晚上好";
  const dateText = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · 周${
    "日一二三四五六"[now.getDay()]
  }`;

  if (!data) {
    return (
      <div className="page">
        {loadError ? (
          <ErrorState message={loadError} onRetry={() => setReloadNonce((n) => n + 1)} />
        ) : (
          <Empty title="正在加载…" />
        )}
      </div>
    );
  }

  const week = data.weekly ?? [];
  const doneTotal = week.reduce((s, d) => s + d.done, 0);
  const createdTotal = week.reduce((s, d) => s + d.created, 0);
  const completion = Math.min(100, Math.round((doneTotal / Math.max(1, doneTotal, createdTotal)) * 100));
  const todayDone = week.length > 0 ? week[week.length - 1].done : 0;
  const topTags = [...tags]
    .filter((t) => (t.task_count ?? 0) > 0)
    .sort((a, b) => b.task_count - a.task_count)
    .slice(0, 12);

  const dragBase = dragRef.current?.base;
  const baseRows = dragBase
    ? Math.max(
        ...(Object.keys(dragBase) as CardId[]).map((id) => dragBase[id].r + dragBase[id].h),
      )
    : 0;
  const totalRows = Math.max(
    ...(Object.keys(layout) as CardId[]).map((id) => layout[id].r + layout[id].h),
    baseRows,
    1,
  );

  const xLabels = week.map((d, i) => {
    const dt = new Date(`${d.date}T00:00:00`);
    if (range <= 7) return "日一二三四五六"[dt.getDay()];
    const every = Math.ceil(week.length / 6);
    return i % every === 0 || i === week.length - 1 ? `${dt.getMonth() + 1}/${dt.getDate()}` : "";
  });

  const open = (view: View) => {
    setMenuFor(null);
    setView(view);
  };

  const card = (
    id: CardId,
    opts: { icon: ReactNode; title: string; view: View; tint?: string; action?: ReactNode },
    body: ReactNode,
  ) => {
    const isMenu = menuFor === id;
    return (
      <div
        key={id}
        ref={(el) => {
          slotRefs.current[id] = el;
        }}
        className={`dash-slot ${dragId === id ? "dragging" : ""} ${isMenu ? "menu-open" : ""}`}
      >
        <div
          className={`card dash-card ${opts.tint ?? ""} ${dragId === id ? "dragging" : ""} ${
            isMenu ? "menu-open" : ""
          }`}
          style={{ animationDelay: `${CARD_ORDER.indexOf(id) * 35}ms` }}
        >
          <h3
          onPointerDown={startDrag(id, "move")}
          onPointerMove={onDragMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          title="拖拽可移动卡片"
        >
          <span className="ico">{opts.icon}</span>
          {opts.title}
          {opts.action}
          <div className="card-menu-wrap" onPointerDown={(e) => e.stopPropagation()}>
            <button
              className="icon-btn"
              title="更多操作"
              onClick={() => setMenuFor(isMenu ? null : id)}
            >
              <MoreHorizontal size={16} />
            </button>
            {isMenu && (
              <div className="card-menu">
                <button onClick={() => open(opts.view)}>打开{opts.title}</button>
                <button
                  onClick={() => {
                    setMenuFor(null);
                    resetCard(id);
                  }}
                >
                  恢复默认尺寸
                </button>
              </div>
            )}
          </div>
          </h3>
          <div className="dash-body">{body}</div>
          <div
            className="dash-resize"
            title="拖拽调整卡片大小"
            onPointerDown={startDrag(id, "resize")}
            onPointerMove={onDragMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{greeting}，{profileName}</h1>
        </div>
        <div className="spacer" />
        <button className="icon-btn muted-btn" onClick={resetLayout} title="重置布局">
          <RotateCcw size={15} />
        </button>
        <button
          className="icon-btn muted-btn has-dot"
          onClick={() => setView("reminders")}
          title="消息提醒"
        >
          <Bell size={15} />
          {unread > 0 && <span className="icon-dot" />}
        </button>
      </div>

      <div className="page-body" ref={bodyRef}>
        {data.stats && (
          <div className="dash-stats" ref={statsRef}>
            {[
              { key: "tasks", label: "待办任务", value: data.stats.tasks_open, icon: <CheckSquare size={13} />, view: "tasks" as View },
              { key: "notes", label: "备忘", value: data.stats.notes, icon: <StickyNote size={13} />, view: "notes" as View },
              { key: "sheets", label: "表格", value: data.stats.sheets, icon: <Table2 size={13} />, view: "resources" as View },
              { key: "files", label: "文件", value: data.stats.files, icon: <FolderOpen size={13} />, view: "resources" as View },
              { key: "vault", label: "保险库", value: data.stats.vault, icon: <KeyRound size={13} />, view: "vault" as View },
              { key: "expiry", label: "到期项", value: data.stats.expiry, icon: <AlarmClock size={13} />, view: "expiry" as View },
              { key: "tags", label: "标签", value: data.stats.tags, icon: <TagIcon size={13} />, view: "tasks" as View },
              { key: "clipboard", label: "剪贴板", value: data.stats.clipboard, icon: <ClipboardList size={13} />, view: "clipboard" as View },
            ].map((s) => (
              <button
                key={s.key}
                className="dash-stat"
                onClick={() => {
                  if (s.key === "sheets" || s.key === "files") {
                    setResourceSeed({ tab: s.key === "files" ? "files" : "sheets" });
                  }
                  setView(s.view);
                }}
                title={`查看${s.label}`}
              >
                {s.icon}
                <b>{s.value}</b>
                <span>{s.label}</span>
              </button>
            ))}
          </div>
        )}
        {data.overdue_count > 0 && (
          <div className="notice danger" style={{ marginBottom: 14 }}>
            <AlarmClock size={15} style={{ marginTop: 2 }} />
            <span>
              有 {data.overdue_count} 项任务已逾期。
              <a style={{ marginLeft: 6, cursor: "pointer" }} onClick={() => setView("tasks")}>
                去处理
              </a>
            </span>
          </div>
        )}
        <div
          className={`dash-canvas ${dragId ? "is-dragging" : ""}`}
          ref={canvasRef}
          style={{ height: totalRows * (rowH + GAP) - GAP }}
        >
          {card(
            "profile",
            { icon: <UserRound size={14} />, title: "我的工作区", view: "settings", tint: "tint-accent" },
            <div className="prof-wrap">
              <div className="profile-tile">
                <div className="avatar-lg">
                  {avatarPath ? (
                    <img src={convertFileSrc(avatarPath)} alt="" />
                  ) : (
                    profileName.slice(0, 1).toUpperCase()
                  )}
                </div>
                <div className="grow">
                  <div className="prof-name">{profileName}</div>
                  <div className="prof-sub">{profileTitle}</div>
                </div>
              </div>
              <div className="prof-stats">
                <div>
                  <b>
                    <CountUp value={data.today_tasks.filter((t) => t.status !== "done").length} />
                  </b>
                  <span>今日待办</span>
                </div>
                <div>
                  <b>
                    <CountUp value={data.overdue_count} />
                  </b>
                  <span>逾期</span>
                </div>
                <div>
                  <b>
                    <CountUp value={data.vault.count} />
                  </b>
                  <span>保险库</span>
                </div>
              </div>
              <div className="prof-week">
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                  <span className="tiny muted">
                    近 {range} 天完成 {doneTotal} 项
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 600 }}>{completion}%</span>
                </div>
                <div className="strength" style={{ marginTop: 0 }}>
                  <i style={{ width: `${completion}%` }} />
                </div>
              </div>
            </div>,
          )}

          {card(
            "chart",
            { icon: <Activity size={14} />, title: "任务节奏", view: "tasks" },
            <div className="chart-wrap">
              <div className="chart-head">
                <div className="chart-legend">
                  <span>
                    <i style={{ background: "#ffb066" }} />
                    新建
                  </span>
                  <span>
                    <i style={{ background: "#5b6cff" }} />
                    完成
                  </span>
                </div>
                <div className="seg mini" role="group" aria-label="时间范围">
                  {[7, 14, 30].map((d) => (
                    <button
                      key={d}
                      className={range === d ? "on" : ""}
                      aria-pressed={range === d}
                      onClick={() => setRange(d)}
                    >
                      {d} 天
                    </button>
                  ))}
                </div>
              </div>
              <WeeklyChart data={week} />
              <div className="chart-x">
                {xLabels.map((l, i) =>
                  l ? (
                    <span
                      key={i}
                      style={{ left: `calc(10px + (100% - 20px) * ${i / Math.max(1, week.length - 1)})` }}
                    >
                      {l}
                    </span>
                  ) : null,
                )}
              </div>
            </div>,
          )}

          {card(
            "revenue",
            { icon: <Target size={14} />, title: "完成概览", view: "tasks", tint: "tint-mint" },
            <div className="prof-wrap">
              <div className="metric-top">
                <div>
                  <div className="metric-value">
                    <CountUp value={doneTotal} />
                    <small>项</small>
                  </div>
                  <div className="metric-sub">新建 {createdTotal} 项</div>
                </div>
                <Donut value={completion} />
              </div>
              <div className="metric-foot">
                <TrendingUp size={13} color="var(--ok)" />
                今日已完成 <b>{todayDone}</b> 项
              </div>
            </div>,
          )}

          {card(
            "tasks",
            {
              icon: <CheckSquare size={14} />,
              title: "今天要做",
              view: "tasks",
              action: (
                <div className="card-menu-wrap" onPointerDown={(e) => e.stopPropagation()}>
                  <button
                    className="icon-btn"
                    title="快速添加任务"
                    onClick={() => {
                      setAddingTask(true);
                      requestAnimationFrame(() => addTaskRef.current?.focus());
                    }}
                  >
                    <Plus size={15} />
                  </button>
                </div>
              ),
            },
            <>
              {data.today_tasks.map((t) => {
                const done = t.status === "done";
                return (
                  <div
                    key={t.id}
                    className={`mini-row${done ? " done" : ""}${
                      overTaskId === t.id ? " drop-target" : ""
                    }`}
                    draggable={!done}
                    onDragStart={(e) => {
                      if (done) return;
                      setDragTaskId(t.id);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", t.id);
                    }}
                    onDragOver={(e) => {
                      if (done || !dragTaskId || dragTaskId === t.id) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (overTaskId !== t.id) setOverTaskId(t.id);
                    }}
                    onDragLeave={() => setOverTaskId((cur) => (cur === t.id ? null : cur))}
                    onDrop={(e) => {
                      e.preventDefault();
                      dropTask(t.id);
                    }}
                    onDragEnd={() => {
                      setDragTaskId(null);
                      setOverTaskId(null);
                    }}
                    onClick={() => setFocusTaskId(t.id)}
                  >
                    <button
                      className={`mini-check${done ? " on" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(t.id, !done);
                      }}
                      title={done ? "标记未完成" : "标记完成"}
                    >
                      {done && <Check size={11} strokeWidth={3.2} />}
                    </button>
                    <span className="mini-title">{t.title}</span>
                    <span
                      className="time"
                      style={!done && t.overdue ? { color: "var(--danger)" } : undefined}
                    >
                      {done ? "已完成" : t.overdue ? "已逾期" : t.due_time || "今天"}
                    </span>
                  </div>
                );
              })}
              {addingTask ? (
                <div className="mini-add">
                  <Plus size={13} />
                  <input
                    ref={addTaskRef}
                    className="mini-add-input"
                    placeholder="输入任务名称，回车创建"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        createInlineTask();
                      } else if (e.key === "Escape") {
                        setAddingTask(false);
                        setNewTaskTitle("");
                      }
                    }}
                    onBlur={() => {
                      if (!newTaskTitle.trim()) setAddingTask(false);
                    }}
                  />
                </div>
              ) : (
                data.today_tasks.length === 0 && <Empty title="无待办" />
              )}
            </>,
          )}

          {card(
            "receipt",
            { icon: <AlarmClock size={14} />, title: "到期小票", view: "expiry", tint: "tint-peach" },
            data.upcoming.length === 0 ? (
              <Empty title="暂无到期项" />
            ) : (
              <>
                <div className="receipt-top">
                  <b>{data.upcoming.length}</b>
                  <span>项到期</span>
                </div>
                {data.upcoming.slice(0, 4).map((u) => (
                  <div
                    key={`${u.kind}-${u.id}`}
                    className="receipt-row"
                    onClick={() => setView("expiry")}
                    style={{ cursor: "pointer" }}
                  >
                    <span className="r-title">{u.title}</span>
                    <span className="r-date">{u.date.slice(5)}</span>
                    <span className={`badge ${u.days <= 3 ? "warn" : ""}`}>{daysLabel(u.days)}</span>
                  </div>
                ))}
                <div className="receipt-total">
                  <span>最近一项</span>
                  <b>{daysLabel(data.upcoming[0].days)}</b>
                </div>
              </>
            ),
          )}

          {card(
            "tags",
            { icon: <TagIcon size={14} />, title: "标签", view: "tasks" },
            topTags.length === 0 ? (
              <Empty title="暂无标签" />
            ) : (
              <div className="tag-cloud">
                {topTags.map((t) => (
                  <button
                    key={t.id}
                    className={`tag-chip tag-c${(t.color % 7) + 1}`}
                    onClick={() => {
                      setFocusTag(t.name);
                      setView("tasks");
                    }}
                    title={`${t.task_count} 条任务`}
                  >
                    {t.name}
                    <span>{t.task_count}</span>
                  </button>
                ))}
              </div>
            ),
          )}

          {card(
            "notes",
            { icon: <StickyNote size={14} />, title: "最近备忘", view: "notes" },
            data.recent_notes.length === 0 ? (
              <Empty title="暂无备忘" />
            ) : (
              data.recent_notes.map((n) => (
                <div
                  key={n.id}
                  className="mini-row"
                  onClick={() => {
                    setActiveNoteId(n.id);
                    setView("notes");
                  }}
                >
                  <span>{n.title || "无标题"}</span>
                  <span className="time">{relativeTime(n.updated_at)}</span>
                  <ArrowRight size={13} style={{ color: "var(--ink-3)" }} />
                </div>
              ))
            ),
          )}

          {card(
            "vault",
            { icon: <KeyRound size={14} />, title: "保险库", view: "vault" },
            !data.vault.initialized ? (
              <div className="vault-empty">
                <span className="tiny muted">未设置主密码</span>
                <button className="btn primary sm" onClick={() => setView("vault")}>
                  <Lock size={14} /> 设置
                </button>
              </div>
            ) : (
              <>
                <div className="row" style={{ marginBottom: 8 }}>
                  {vault.unlocked ? (
                    <Unlock size={14} color="var(--ok)" />
                  ) : (
                    <Lock size={14} color="var(--danger)" />
                  )}
                  <span style={{ fontSize: 12.5, color: "var(--ink-2)" }}>
                    {vault.unlocked ? "已解锁" : "已锁定"}
                  </span>
                  <span className="badge" style={{ marginLeft: "auto" }}>
                    {data.vault.count} 条
                  </span>
                </div>
                {data.vault.recent.length > 0 ? (
                  data.vault.recent.map((r) => (
                    <div key={r.id} className="mini-row" onClick={() => setView("vault")}>
                      <span>{r.title}</span>
                    </div>
                  ))
                ) : (
                  <p className="tiny muted" style={{ margin: "4px 0 0" }}>
                    暂无条目
                  </p>
                )}
                {data.vault_upcoming_count > 0 && (
                  <div className="badge warn" style={{ marginTop: 8 }}>
                    {data.vault_upcoming_count} 项临近到期
                  </div>
                )}
              </>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
