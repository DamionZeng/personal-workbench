import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tagClass } from "../utils";
import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  Hash,
  Info,
  RefreshCw,
  X,
} from "lucide-react";
import { useApp } from "../store";
import type { Tag } from "../types";

export function Modal({
  title,
  sub,
  children,
  footer,
  onClose,
  wide,
  drawer,
}: {
  title: string;
  sub?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
  drawer?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className={`backdrop ${drawer ? "drawer-backdrop" : ""}`}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className={`modal ${wide ? "wide" : ""} ${drawer ? "drawer" : ""}`}>
        <div className="row modal-head">
          <div className="grow">
            <h2>{title}</h2>
            {sub && <p className="sub">{sub}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={17} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** 全局轻量 Tooltip：接管原生 title 提示，避免系统默认灰白气泡 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; above: boolean } | null>(null);

  useEffect(() => {
    let timer = 0;
    let target: HTMLElement | null = null;
    let saved = "";

    const restore = () => {
      if (target) {
        target.setAttribute("title", saved);
        target = null;
      }
    };
    const hide = () => {
      window.clearTimeout(timer);
      restore();
      setTip(null);
    };
    const find = (n: EventTarget | null) =>
      n instanceof Element ? (n.closest("[title]") as HTMLElement | null) : null;

    const onOver = (e: MouseEvent) => {
      const el = find(e.target);
      if (!el || el === target) return;
      hide();
      const text = (el.getAttribute("title") || "").trim();
      if (!text) return;
      target = el;
      saved = text;
      el.removeAttribute("title");
      timer = window.setTimeout(() => {
        if (!target) return;
        const r = target.getBoundingClientRect();
        const est = Math.min(280, Math.max(86, text.length * 12 + 24));
        const half = est / 2;
        const x = Math.min(window.innerWidth - half - 10, Math.max(half + 10, r.left + r.width / 2));
        const above = r.top > 42;
        setTip({ text, x, y: above ? r.top - 9 : r.bottom + 9, above });
      }, 300);
    };

    const onOut = (e: MouseEvent) => {
      if (!target) return;
      const related = e.relatedTarget;
      if (related instanceof Node && target.contains(related)) return;
      hide();
    };

    document.addEventListener("mouseover", onOver);
    document.addEventListener("mouseout", onOut);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("mousedown", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      document.removeEventListener("mouseover", onOver);
      document.removeEventListener("mouseout", onOut);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("mousedown", hide, true);
      window.removeEventListener("blur", hide);
      window.clearTimeout(timer);
      restore();
    };
  }, []);

  if (!tip) return null;
  return createPortal(
    <div
      className={`app-tooltip ${tip.above ? "above" : "below"}`}
      style={{ left: tip.x, top: tip.y }}
      role="tooltip"
    >
      {tip.text}
    </div>,
    document.body,
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismiss);
  const icons: Record<string, React.ReactNode> = {
    success: <CheckCircle2 size={15} />,
    error: <AlertTriangle size={15} />,
    info: <Info size={15} />,
  };
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.type}`} onClick={() => dismiss(t.id)}>
          <span className="toast-ico">{icons[t.type] ?? icons.info}</span>
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button
              className="toast-action"
              onClick={(e) => {
                e.stopPropagation();
                dismiss(t.id);
                t.action!.onClick();
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function Switch({
  on,
  onChange,
  disabled,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      className={`switch ${on ? "on" : ""}`}
      onClick={() => !disabled && onChange(!on)}
      disabled={disabled}
      aria-pressed={on}
    />
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
  chip,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  chip?: boolean;
}) {
  return (
    <label className={`check ${chip ? "check-chip" : ""} ${disabled ? "disabled" : ""}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="box">
        <Check size={11} strokeWidth={3.2} />
      </span>
      {label && <span className="check-label">{label}</span>}
    </label>
  );
}

export type SelectOption = { value: string; label: string; icon?: React.ReactNode };

export function Select({
  value,
  options,
  onChange,
  placeholder = "请选择",
  size = "md",
  disabled,
  style,
  ariaLabel,
}: {
  value: string;
  options: SelectOption[];
  onChange: (v: string) => void;
  placeholder?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  style?: React.CSSProperties;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value) ?? null;

  const place = () => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const menuH = Math.min(264, options.length * 36 + 12);
    const roomBelow = window.innerHeight - r.bottom - 10;
    const roomAbove = r.top - 10;
    const up = roomBelow < menuH && roomAbove > roomBelow;
    setPos({
      left: r.left,
      width: r.width,
      top: up ? Math.max(8, r.top - Math.min(menuH, roomAbove - 4) - 6) : r.bottom + 6,
    });
  };

  const openMenu = () => {
    if (disabled) return;
    const i = options.findIndex((o) => o.value === value);
    setActive(i < 0 ? 0 : i);
    place();
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const choose = (i: number) => {
      const opt = options[i];
      if (!opt) return;
      onChange(opt.value);
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setActive((a) => Math.min(options.length - 1, a + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setActive((a) => Math.max(0, a - 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        setActive(0);
      } else if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        setActive(Math.max(0, options.length - 1));
      } else if (e.key === "Tab") {
        setOpen(false);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        choose(active);
      }
    };
    const onMove = () => place();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active, options, value]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`select-trigger ${size}`}
        style={style}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        {selected?.icon && <span className="sel-ico">{selected.icon}</span>}
        <span className={`sel-label ${selected ? "" : "placeholder"}`}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown size={14} className="sel-caret" />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            className="select-pop"
            style={{ left: pos.left, top: pos.top, width: pos.width }}
            role="listbox"
            aria-label={ariaLabel}
          >
            {options.length === 0 && <div className="select-empty">暂无可选项</div>}
            {options.map((o, i) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={o.value === value}
                className={`select-option ${i === active ? "active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                {o.icon && <span className="o-ico">{o.icon}</span>}
                <span className="o-label">{o.label}</span>
                {o.value === value && <Check size={13} className="o-check" />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

export type ContextMenuItem = {
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  onClick: () => void;
};

export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    const close = () => closeRef.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return createPortal(
    <div
      ref={ref}
      className="menu context-menu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {items.map((it, i) => (
        <button
          key={i}
          className={it.danger ? "danger" : ""}
          onClick={() => {
            it.onClick();
            onClose();
          }}
        >
          {it.icon && <span className="ctx-ico">{it.icon}</span>}
          <span>{it.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

/* ---------- 日期选择器 ---------- */

const pad2 = (n: number) => String(n).padStart(2, "0");
const toYmd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function parseYmd(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

export function DatePicker({
  value,
  onChange,
  placeholder = "选择日期",
  clearable = true,
  style,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  clearable?: boolean;
  style?: React.CSSProperties;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [view, setView] = useState(() => {
    const d = parseYmd(value) ?? new Date();
    return { y: d.getFullYear(), m: d.getMonth() };
  });
  const trig = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  const toggle = () => {
    if (!open) {
      if (!value) onChange(toYmd(new Date()));
      const d = parseYmd(value) ?? new Date();
      setView({ y: d.getFullYear(), m: d.getMonth() });
      const r = trig.current?.getBoundingClientRect();
      if (r) {
        const w = 268;
        const h = 336;
        const below = r.bottom + 6;
        setPos({
          left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
          top: below + h > window.innerHeight ? Math.max(8, r.top - h - 6) : below,
        });
      }
    }
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || trig.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const first = new Date(view.y, view.m, 1);
  const lead = (first.getDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => new Date(view.y, view.m, i - lead + 1));
  const today = toYmd(new Date());
  const shift = (delta: number) => {
    const d = new Date(view.y, view.m + delta, 1);
    setView({ y: d.getFullYear(), m: d.getMonth() });
  };
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  return (
    <div className="picker" style={style}>
      <button
        ref={trig}
        type="button"
        className="input picker-trigger"
        aria-label={ariaLabel ?? placeholder}
        onClick={toggle}
      >
        <CalendarDays size={14} className="picker-ico" />
        <span className={value ? "" : "muted"}>{value ? value.split("-").join("/") : placeholder}</span>
        <ChevronDown size={14} className="picker-caret" />
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className="dp-pop"
            style={{ left: pos.left, top: pos.top }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dp-head">
              <span className="dp-title">
                {view.y}年{view.m + 1}月
              </span>
              <button className="dp-nav" onClick={() => shift(-1)} aria-label="上个月">
                <ChevronLeft size={15} />
              </button>
              <button className="dp-nav" onClick={() => shift(1)} aria-label="下个月">
                <ChevronRight size={15} />
              </button>
            </div>
            <div className="dp-grid">
              {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
                <span key={d} className="dp-dow">
                  {d}
                </span>
              ))}
              {cells.map((d, i) => {
                const ds = toYmd(d);
                return (
                  <button
                    key={i}
                    className={`dp-day${d.getMonth() !== view.m ? " is-out" : ""}${
                      ds === today ? " is-today" : ""
                    }${ds === value ? " is-sel" : ""}`}
                    onClick={() => pick(ds)}
                  >
                    {d.getDate()}
                  </button>
                );
              })}
            </div>
            <div className="dp-foot">
              {clearable ? (
                <button onClick={() => pick("")}>清除</button>
              ) : (
                <span />
              )}
              <button onClick={() => pick(today)}>今天</button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/* ---------- 时间选择器 ---------- */

export function TimePicker({
  value,
  onChange,
  placeholder = "选择时间",
  clearable = true,
  style,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  clearable?: boolean;
  style?: React.CSSProperties;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const trig = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const hourWheel = useRef<HTMLDivElement>(null);
  const minWheel = useRef<HTMLDivElement>(null);
  const settle = useRef<number | undefined>(undefined);
  const initializing = useRef(false);
  const ITEM = 30;
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  const hour = m ? Number(m[1]) : null;
  const minute = m ? Number(m[2]) : null;
  const mins: string[] = [];
  for (let i = 0; i < 60; i += 5) mins.push(pad2(i));
  if (minute !== null && !mins.includes(pad2(minute))) {
    mins.push(pad2(minute));
    mins.sort();
  }

  const toggle = () => {
    if (!open) {
      if (!value) {
        const now = new Date();
        onChange(`${pad2(now.getHours())}:${pad2(now.getMinutes())}`);
      }
      const r = trig.current?.getBoundingClientRect();
      if (r) {
        const w = 196;
        const h = 268;
        const below = r.bottom + 6;
        setPos({
          left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
          top: below + h > window.innerHeight ? Math.max(8, r.top - h - 6) : below,
        });
      }
    }
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || trig.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    initializing.current = true;
    const raf = requestAnimationFrame(() => {
      hourWheel.current?.scrollTo({ top: (hour ?? new Date().getHours()) * ITEM });
      const idx = mins.indexOf(pad2(minute ?? 0));
      minWheel.current?.scrollTo({ top: Math.max(0, idx) * ITEM });
      window.setTimeout(() => {
        initializing.current = false;
      }, 180);
    });
    return () => {
      cancelAnimationFrame(raf);
      initializing.current = false;
      window.clearTimeout(settle.current);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const scrollTo = (el: HTMLDivElement | null, index: number, smooth = false) => {
    el?.scrollTo({ top: index * ITEM, behavior: smooth ? "smooth" : "auto" });
  };

  const onWheelScroll = (kind: "h" | "m") => {
    if (initializing.current) return;
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      if (kind === "h") {
        const el = hourWheel.current;
        if (!el) return;
        const h = Math.max(0, Math.min(23, Math.round(el.scrollTop / ITEM)));
        onChange(`${pad2(h)}:${pad2(minute ?? 0)}`);
      } else {
        const el = minWheel.current;
        if (!el) return;
        const i = Math.max(0, Math.min(mins.length - 1, Math.round(el.scrollTop / ITEM)));
        onChange(`${pad2(hour ?? new Date().getHours())}:${mins[i]}`);
      }
    }, 110);
  };

  const pickHour = (h: number) => {
    onChange(`${pad2(h)}:${pad2(minute ?? 0)}`);
    scrollTo(hourWheel.current, h, true);
  };
  const pickMinute = (i: number) => {
    onChange(`${pad2(hour ?? new Date().getHours())}:${mins[i]}`);
    scrollTo(minWheel.current, i, true);
  };

  return (
    <div className="picker" style={style}>
      <button
        ref={trig}
        type="button"
        className="input picker-trigger"
        aria-label={ariaLabel ?? placeholder}
        onClick={toggle}
      >
        <Clock size={14} className="picker-ico" />
        <span className={value ? "" : "muted"}>{value || placeholder}</span>
        <ChevronDown size={14} className="picker-caret" />
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className="tp-pop"
            style={{ left: pos.left, top: pos.top }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="tp-head">
              <span>时间</span>
              <b>{value || "--:--"}</b>
            </div>
            <div className="tp-wheels">
              <div className="tp-band" />
              <div className="tp-wheel" ref={hourWheel} onScroll={() => onWheelScroll("h")}>
                <div className="tp-pad" />
                {Array.from({ length: 24 }, (_, h) => (
                  <button key={h} className={hour === h ? "on" : ""} onClick={() => pickHour(h)}>
                    {pad2(h)}
                  </button>
                ))}
                <div className="tp-pad" />
              </div>
              <span className="tp-sep">:</span>
              <div className="tp-wheel" ref={minWheel} onScroll={() => onWheelScroll("m")}>
                <div className="tp-pad" />
                {mins.map((mm, i) => (
                  <button key={mm} className={minute === Number(mm) ? "on" : ""} onClick={() => pickMinute(i)}>
                    {mm}
                  </button>
                ))}
                <div className="tp-pad" />
              </div>
            </div>
            <div className="tp-foot">
              {clearable ? (
                <button
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  清除
                </button>
              ) : (
                <span />
              )}
              <div className="tp-actions">
                <button
                  onClick={() => {
                    const d = new Date();
                    onChange(`${pad2(d.getHours())}:${pad2(Math.floor(d.getMinutes() / 5) * 5)}`);
                    setOpen(false);
                  }}
                >
                  现在
                </button>
                <button className="primary" onClick={() => setOpen(false)}>
                  完成
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function PasswordInput({
  value,
  onChange,
  placeholder,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <input
        className="input"
        type={show ? "text" : "password"}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        style={{ paddingRight: 38 }}
      />
      <button
        type="button"
        className="icon-btn"
        style={{ position: "absolute", right: 4, top: 3 }}
        onClick={() => setShow(!show)}
        aria-label="显示密码"
      >
        {show ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
}

export function TagPicker({
  tags,
  onChange,
  suggestions,
  placement = "below",
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  suggestions: Tag[];
  placement?: "above" | "below";
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  const filtered = suggestions
    .filter(
      (s) =>
        !tags.includes(s.name) &&
        (!text.trim() || s.name.toLowerCase().includes(text.trim().toLowerCase())),
    )
    .slice(0, 8);

  const add = (name: string) => {
    const n = name.trim();
    if (!n || tags.includes(n)) return;
    onChange([...tags, n]);
    setText("");
    setActive(0);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const chips = tags.length > 0 && (
    <div className="row wrap" style={{ gap: 6, marginTop: placement === "below" ? 7 : 0, marginBottom: placement === "above" ? 7 : 0 }}>
      {tags.map((t) => (
        <span
          key={t}
          className={tagClass(t)}
          style={{ cursor: "pointer" }}
          onClick={() => onChange(tags.filter((x) => x !== t))}
        >
          {t} <X size={10} />
        </span>
      ))}
    </div>
  );

  return (
    <div ref={wrapRef}>
      {placement === "above" && chips}
      <div className="tag-field">
        <input
          className="input"
          value={text}
          placeholder="输入标签后回车"
          autoComplete="off"
          onFocus={() => setOpen(filtered.length > 0)}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.nativeEvent.stopPropagation();
              if (open && filtered[active]) add(filtered[active].name);
              else add(text);
            } else if (e.key === "ArrowDown" && filtered.length > 0) {
              e.preventDefault();
              e.nativeEvent.stopPropagation();
              setOpen(true);
              setActive((a) => Math.min(filtered.length - 1, a + 1));
            } else if (e.key === "ArrowUp" && filtered.length > 0) {
              e.preventDefault();
              e.nativeEvent.stopPropagation();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Escape") {
              e.nativeEvent.stopPropagation();
              setOpen(false);
            } else if (e.key === "Backspace" && !text && tags.length) {
              onChange(tags.slice(0, -1));
            }
          }}
        />
        {open && filtered.length > 0 && (
          <div className="tag-suggest" role="listbox">
            {filtered.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={i === active ? "active" : ""}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(s.name)}
              >
                <Hash size={12} />
                <span className="tg-name">{s.name}</span>
                <span className="tg-count">{s.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {placement === "below" && chips}
    </div>
  );
}

export function Empty({ icon, title, hint }: { icon?: React.ReactNode; title: string; hint?: string }) {
  return (
    <div className="empty">
      {icon && <div className="big">{icon}</div>}
      <div>{title}</div>
      {hint && <div className="tiny">{hint}</div>}
    </div>
  );
}

/** 数据加载失败时的统一状态，避免页面永久停留在「正在加载」 */
export function ErrorState({
  message,
  onRetry,
}: {
  message?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="empty">
      <div className="big" style={{ color: "var(--danger)" }}>
        <AlertTriangle size={22} />
      </div>
      <div>加载失败</div>
      {message && (
        <div className="tiny" style={{ maxWidth: 460, wordBreak: "break-word" }}>
          {message}
        </div>
      )}
      {onRetry && (
        <button className="btn sm" style={{ marginTop: 10 }} onClick={onRetry}>
          <RefreshCw size={12} /> 重试
        </button>
      )}
    </div>
  );
}

export function Confirm({
  title,
  message,
  confirmText = "确认",
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  /** 支持异步：在 Promise 完成前保持弹窗与按钮忙碌态，避免重复提交 */
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // 失败时保持弹窗打开，具体错误由调用方提示
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className={danger ? "btn danger" : "btn primary"}
            onClick={run}
            disabled={busy}
          >
            {busy ? "处理中…" : confirmText}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: "var(--ink-2)", fontSize: 13.5, lineHeight: 1.7 }}>{message}</p>
    </Modal>
  );
}
