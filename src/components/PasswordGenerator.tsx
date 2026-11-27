import { useMemo, useState } from "react";
import { Copy, RefreshCw, Wand2 } from "lucide-react";
import { Checkbox, Modal } from "./Common";
import { useApp } from "../store";
import { api } from "../api";

const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const DIGITS = "23456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{};:,.<>?";
const AMBIGUOUS = /[0O1lI]/g;

function pick(pool: string): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return pool[arr[0] % pool.length];
}

export function passwordStrength(pw: string): { level: number; label: string; percent: number; hint: string } {
  let variety = 0;
  if (/[a-z]/.test(pw)) variety++;
  if (/[A-Z]/.test(pw)) variety++;
  if (/[0-9]/.test(pw)) variety++;
  if (/[^a-zA-Z0-9]/.test(pw)) variety++;
  const len = pw.length;
  let level = 0;
  if (len >= 8 && variety >= 2) level = 1;
  if (len >= 12 && variety >= 3) level = 2;
  if (len >= 16 && variety >= 3) level = 3;
  if (len >= 20 && variety >= 4) level = 4;
  const labels = ["弱", "一般", "较强", "强", "很强"];
  const hints = [
    "建议至少 10 个字符并混合多类字符",
    "可再增加长度或字符种类",
    "离线破解需要较长时间",
    "足以抵御常见暴力破解",
    "强度很高，适合作为主密码",
  ];
  return { level, label: labels[level], percent: [18, 40, 62, 82, 100][level], hint: hints[level] };
}

export function StrengthBar({ password }: { password: string }) {
  const s = passwordStrength(password);
  return (
    <div>
      <div className="strength">
        <i style={{ width: `${s.percent}%`, background: s.level >= 3 ? "var(--ok)" : s.level === 2 ? "var(--warn)" : "var(--danger)" }} />
      </div>
      <div className="tiny muted" style={{ marginTop: 4 }}>
        强度：{s.label} · {s.hint}
      </div>
    </div>
  );
}

export function PasswordGenerator({
  onUse,
  onClose,
  title = "密码生成器",
}: {
  onUse?: (password: string) => void;
  onClose: () => void;
  title?: string;
}) {
  const toast = useApp((s) => s.toast);
  const [length, setLength] = useState(20);
  const [upper, setUpper] = useState(true);
  const [lower, setLower] = useState(true);
  const [digits, setDigits] = useState(true);
  const [symbols, setSymbols] = useState(true);
  const [exclude, setExclude] = useState(false);
  const [seed, setSeed] = useState(0);

  const password = useMemo(() => {
    let pool = "";
    if (upper) pool += UPPER;
    if (lower) pool += LOWER;
    if (digits) pool += DIGITS;
    if (symbols) pool += SYMBOLS;
    if (exclude) pool = pool.replace(AMBIGUOUS, "");
    if (!pool) pool = LOWER;
    let out = "";
    for (let i = 0; i < length; i++) out += pick(pool);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [length, upper, lower, digits, symbols, exclude, seed]);

  const s = passwordStrength(password);
  const pct = Math.round(((length - 8) / (64 - 8)) * 100);

  const copy = async () => {
    try {
      await api.clipboardCopyText(password, true);
      toast("已复制，20 秒后自动清空剪贴板", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  return (
    <Modal
      title={title}
      sub="不会写入任何历史记录"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          {onUse && (
            <button
              className="btn"
              onClick={() => {
                onUse(password);
                onClose();
              }}
            >
              <Wand2 size={14} /> 填入当前条目
            </button>
          )}
          <button className="btn primary" onClick={copy}>
            <Copy size={14} /> 复制
          </button>
        </>
      }
    >
      <div className="pgen-box">
        <span className="mono grow" style={{ fontSize: 14.5 }}>
          {password}
        </span>
        <button className="icon-btn" title="重新生成" onClick={() => setSeed((x) => x + 1)}>
          <RefreshCw size={15} />
        </button>
      </div>
      <div className="strength">
        <i
          style={{
            width: `${s.percent}%`,
            background: s.level >= 3 ? "var(--ok)" : s.level === 2 ? "var(--warn)" : "var(--danger)",
          }}
        />
      </div>
      <div className="tiny muted" style={{ margin: "5px 0 18px" }}>
        强度：{s.label} · {s.hint}
      </div>

      <div className="field">
        <label>长度：{length}</label>
        <input
          type="range"
          className="range"
          min={8}
          max={64}
          value={length}
          style={{
            width: "100%",
            background: `linear-gradient(90deg, var(--accent) 0 ${pct}%, var(--line-2) ${pct}% 100%)`,
          }}
          onChange={(e) => setLength(Number(e.target.value))}
        />
      </div>

      <div className="row wrap" style={{ gap: 8 }}>
        <Checkbox chip checked={upper} onChange={setUpper} label="大写字母" />
        <Checkbox chip checked={lower} onChange={setLower} label="小写字母" />
        <Checkbox chip checked={digits} onChange={setDigits} label="数字" />
        <Checkbox chip checked={symbols} onChange={setSymbols} label="符号" />
      </div>
      <div style={{ marginTop: 10 }}>
        <Checkbox
          checked={exclude}
          onChange={setExclude}
          label="排除易混淆字符（0 O 1 l I）"
        />
      </div>
      {!upper && !lower && !digits && !symbols && (
        <p className="tiny" style={{ color: "var(--danger)", marginBottom: 0 }}>
          至少保留两类字符
        </p>
      )}
    </Modal>
  );
}
