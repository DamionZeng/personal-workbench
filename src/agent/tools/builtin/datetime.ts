import type { ToolSpec } from "../../types";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const pad = (n: number) => String(n).padStart(2, "0");

function fmt(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDate(raw: unknown): Date {
  const text = typeof raw === "string" ? raw.trim() : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (!Number.isNaN(d.getTime())) return d;
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  d.setDate(d.getDate() + days);
  return d;
}

function weekdayOf(d: Date): string {
  return WEEKDAYS[d.getDay()] ?? "";
}

function weekRange(base: Date): { start: string; end: string } {
  const day = base.getDay();
  const offsetToMonday = day === 0 ? -6 : 1 - day;
  const start = addDays(base, offsetToMonday);
  const end = addDays(start, 6);
  return { start: fmt(start), end: fmt(end) };
}

function monthRange(base: Date): { start: string; end: string } {
  const start = new Date(base.getFullYear(), base.getMonth(), 1);
  const end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
  return { start: fmt(start), end: fmt(end) };
}

const dateCalc: ToolSpec = {
  name: "date_calc",
  description:
    "计算日期、星期与时间范围。用于“N 天后”“下周一”“本月底”“这周还剩几天”等需要准确日期的场景，不要心算。",
  whenToUse: "涉及相对日期、时间范围、星期或日期间隔时。",
  whenNotToUse: "只需要读取已有任务日期时，直接用 list_tasks/get_task。",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["now", "add_days", "week_range", "month_range", "weekday", "diff_days"],
        description: "计算类型",
      },
      date: { type: "string", description: "基准日期 YYYY-MM-DD，默认今天" },
      days: { type: "number", description: "add_days 使用的天数，可为负数" },
      date2: { type: "string", description: "diff_days 的第二个日期 YYYY-MM-DD" },
    },
    required: ["action"],
    additionalProperties: false,
  },
  risk: "safe",
  readOnly: true,
  resultBudget: 1_000,
  summarize: (a) => {
    const action = String(a.action ?? "");
    if (action === "add_days") return `计算 ${a.days ?? 0} 天后的日期`;
    if (action === "week_range") return "计算本周日期范围";
    if (action === "month_range") return "计算本月日期范围";
    return "计算日期与星期";
  },
  run: async (a) => {
    const action = String(a.action ?? "now");
    const base = parseDate(a.date);
    if (action === "now") {
      const now = new Date();
      return {
        ok: true,
        summary: `现在是 ${fmt(now)} ${pad(now.getHours())}:${pad(now.getMinutes())} ${weekdayOf(now)}`,
        data: {
          date: fmt(now),
          time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
          weekday: weekdayOf(now),
          iso: now.toISOString(),
        },
      };
    }
    if (action === "add_days") {
      const days = typeof a.days === "number" ? a.days : 0;
      const target = addDays(base, days);
      return {
        ok: true,
        summary: `${fmt(base)} ${days >= 0 ? "+" : ""}${days} 天 = ${fmt(target)} ${weekdayOf(target)}`,
        data: { date: fmt(target), weekday: weekdayOf(target) },
      };
    }
    if (action === "week_range") {
      const range = weekRange(base);
      return {
        ok: true,
        summary: `本周：${range.start} 至 ${range.end}`,
        data: range,
      };
    }
    if (action === "month_range") {
      const range = monthRange(base);
      return {
        ok: true,
        summary: `本月：${range.start} 至 ${range.end}`,
        data: range,
      };
    }
    if (action === "weekday") {
      return {
        ok: true,
        summary: `${fmt(base)} 是 ${weekdayOf(base)}`,
        data: { date: fmt(base), weekday: weekdayOf(base) },
      };
    }
    if (action === "diff_days") {
      const target = parseDate(a.date2);
      const diff = Math.round(
        (target.getTime() - base.getTime()) / (24 * 60 * 60 * 1000),
      );
      return {
        ok: true,
        summary: `${fmt(base)} 到 ${fmt(target)} 相差 ${diff} 天`,
        data: { days: diff, from: fmt(base), to: fmt(target) },
      };
    }
    throw new Error(`不支持的 action：${action}`);
  },
};

export const DATETIME_TOOLS: ToolSpec[] = [dateCalc];
