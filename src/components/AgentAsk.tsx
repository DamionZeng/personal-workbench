import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import type { AskRequest } from "../agent/types";

export function AgentAsk({
  request,
  onDecide,
}: {
  request: AskRequest;
  onDecide: (values: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const multiple = request.allowMultiple === true;

  const toggle = (value: string) => {
    if (!multiple) {
      setSelected([value]);
      return;
    }
    setSelected((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value],
    );
  };

  const confirm = () => {
    const values = [...selected];
    const text = custom.trim();
    if (text) values.push(text);
    if (!values.length) return;
    onDecide(values);
  };

  return (
    <div className="agent-ask">
      <div className="aa-head">
        <MessageCircleQuestion size={15} />
        <span>{request.question}</span>
      </div>
      {request.context && <div className="agent-ask-context">{request.context}</div>}
      <div className="agent-ask-options">
        {request.options.map((opt) => {
          const value = opt.value ?? opt.label;
          const active = selected.includes(value);
          return (
            <button
              key={value}
              className={`agent-ask-option${active ? " active" : ""}`}
              onClick={() => toggle(value)}
              title={opt.description}
            >
              <span className="agent-ask-label">{opt.label}</span>
              {opt.description && (
                <span className="agent-ask-desc">{opt.description}</span>
              )}
            </button>
          );
        })}
      </div>
      {request.allowCustom !== false && (
        <input
          className="agent-ask-input"
          value={custom}
          placeholder="或者直接输入你的答案"
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              confirm();
            }
          }}
        />
      )}
      <div className="aa-actions">
        <button
          className="btn primary"
          disabled={selected.length === 0 && !custom.trim()}
          onClick={confirm}
        >
          确认选择
        </button>
      </div>
    </div>
  );
}
