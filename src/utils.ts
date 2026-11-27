import { useEffect, useState } from "react";

/** 输入防抖：返回延迟更新后的值，避免每次按键都触发一次后端请求 */
export function useDebounced<T>(value: T, delay = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** 根据标签名稳定映射到 1~7 号色板，保证同名标签颜色一致 */
export function tagTone(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return (h % 7) + 1;
}

export function tagClass(name: string): string {
  return `tag tag-c${tagTone(name)}`;
}

export function todayStr(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return todayStr(dt);
}

export function fmtDateTime(ts: string): string {
  if (!ts) return "";
  return ts.replace("T", " ").slice(0, 16);
}

export function relativeTime(ts: string): string {
  if (!ts) return "";
  const then = new Date(ts.replace(" ", "T")).getTime();
  const diff = Date.now() - then;
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  return ts.slice(0, 10);
}

export function daysLabel(days: number): string {
  if (days === 0) return "今天到期";
  if (days < 0) return `已过期 ${Math.abs(days)} 天`;
  return `${days} 天后到期`;
}

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function priorityLabel(p: number): string {
  return p === 3 ? "高" : p === 2 ? "中" : p === 1 ? "低" : "";
}

export interface ParsedCapture {
  kind: "task" | "note" | "search" | "vault" | "chat";
  title: string;
  priority: number;
  due_date: string | null;
  due_time: string | null;
  tags: string[];
}

const WEEK: Record<string, number> = {
  日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6,
};

export function parseCapture(raw: string): ParsedCapture {
  let text = raw.trim();
  let kind: ParsedCapture["kind"] = "task";
  const prefix = text.match(/^\/([tnpcs])(?:\s+|$)/);
  if (prefix) {
    const map: Record<string, ParsedCapture["kind"]> = {
      t: "task",
      n: "note",
      p: "vault",
      c: "chat",
      s: "search",
    };
    kind = map[prefix[1]];
    text = text.slice(prefix[0].length).trim();
  } else if (text.startsWith("?")) {
    kind = "search";
    text = text.replace(/^\?\s*/, "");
  }

  let priority = 0;
  text = text.replace(/!(高|中|低)/g, (_, p) => {
    priority = p === "高" ? 3 : p === "中" ? 2 : 1;
    return "";
  });

  const tags: string[] = [];
  text = text.replace(/#([^\s#]{1,20})/g, (_, t) => {
    tags.push(t);
    return "";
  });

  let due_date: string | null = null;
  const today = new Date();
  const base = todayStr(today);
  const dow = today.getDay();

  const patterns: { re: RegExp; fn: (m: RegExpMatchArray) => string | null }[] = [
    {
      re: /(\d{4})-(\d{1,2})-(\d{1,2})/,
      fn: (m) => `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`,
    },
    {
      re: /(\d{1,2})月(\d{1,2})日?/,
      fn: (m) => {
        const mo = Number(m[1]);
        const day = Number(m[2]);
        let year = today.getFullYear();
        const candidate = new Date(year, mo - 1, day);
        if (candidate.getTime() < new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) {
          year += 1;
        }
        return `${year}-${pad(mo)}-${pad(day)}`;
      },
    },
    {
      re: /(大后天|后天|明天|今天)/,
      fn: (m) => addDays(base, m[1] === "今天" ? 0 : m[1] === "明天" ? 1 : m[1] === "后天" ? 2 : 3),
    },
    {
      re: /下周([一二三四五六日天])/,
      fn: (m) => {
        const target = WEEK[m[1]];
        const delta = (target - dow + 7) % 7;
        return addDays(base, delta + 7);
      },
    },
    {
      re: /周([一二三四五六日天])/,
      fn: (m) => {
        const target = WEEK[m[1]];
        const delta = (target - dow + 7) % 7;
        return addDays(base, delta);
      },
    },
    {
      re: /(\d+)天后/,
      fn: (m) => addDays(base, Number(m[1])),
    },
  ];

  for (const p of patterns) {
    const m = text.match(p.re);
    if (m) {
      const d = p.fn(m);
      if (d) {
        due_date = d;
        text = text.replace(m[0], " ");
        break;
      }
    }
  }

  return {
    kind,
    title: text.replace(/\s+/g, " ").trim(),
    priority,
    due_date,
    due_time: null,
    tags,
  };
}

export function highlight(text: string, q: string): { text: string; hit: boolean } {
  return { text, hit: !!q && text.toLowerCase().includes(q.toLowerCase()) };
}

export const COLOR_OPTIONS = [
  "默认",
  "红",
  "橙",
  "黄",
  "绿",
  "青",
  "蓝",
  "紫",
];

export function tagColorClass(color: number): string {
  return color > 0 ? `tag-c${color}` : "";
}
