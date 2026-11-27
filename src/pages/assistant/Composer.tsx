import { Check, ChevronDown, Loader2, Mic, Send, Server, Square, Wand2, X } from "lucide-react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { AiModelConfig } from "../../ai";
import { detectSlash, SlashMenu, type SlashItem } from "../../components/SlashMenu";

/** 输入框里已选中的技能 / MCP 标签 */
export interface PickedTag {
  id: string;
  kind: "skill" | "mcp";
  name: string;
  hint: string;
}

export type SlashState = { start: number; query: string } | null;

/** 底部输入区：标签、/ 选择菜单、语音、模型切换与发送 */
export function Composer({
  slash,
  setSlash,
  slashList,
  slashIndex,
  setSlashIndex,
  pickSlash,
  picked,
  setPicked,
  input,
  setInput,
  inputRef,
  voice,
  busy,
  modelList,
  current,
  modelOpen,
  setModelOpen,
  modelWrapRef,
  chooseModel,
  sessionRunning,
  send,
  composeText,
  stop,
  toggleVoice,
}: {
  slash: SlashState;
  setSlash: (value: SlashState) => void;
  slashList: SlashItem[];
  slashIndex: number;
  setSlashIndex: Dispatch<SetStateAction<number>>;
  pickSlash: (item: SlashItem) => void;
  picked: PickedTag[];
  setPicked: Dispatch<SetStateAction<PickedTag[]>>;
  input: string;
  setInput: (value: string) => void;
  inputRef: RefObject<HTMLTextAreaElement>;
  voice: "idle" | "recording" | "transcribing";
  busy: boolean;
  modelList: AiModelConfig[];
  current: AiModelConfig | null | undefined;
  modelOpen: boolean;
  setModelOpen: Dispatch<SetStateAction<boolean>>;
  modelWrapRef: RefObject<HTMLDivElement>;
  chooseModel: (id: string) => void;
  sessionRunning: boolean;
  send: (text: string) => void;
  composeText: () => string;
  stop: () => void;
  toggleVoice: () => void;
}) {
  return (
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
        {voice === "recording" && (
          <span className="composer-hint">正在录音，点击麦克风结束</span>
        )}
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
  );
}
