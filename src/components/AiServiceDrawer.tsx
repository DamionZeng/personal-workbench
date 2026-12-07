import { useState } from "react";
import { ChevronDown, Star, Trash2, Zap } from "lucide-react";
import { useApp } from "../store";
import {
  AI_PROVIDERS,
  newAiModelId,
  readAiModels,
  readSttConfig,
  readTtsConfig,
  serializeAiModels,
  testAiModel,
  type AiModelConfig,
  type TtsProvider,
} from "../ai";
import { Modal, PasswordInput } from "./Common";

export type AiServiceMode = "chat" | "stt" | "tts";

const MODE_META: Record<AiServiceMode, { title: string; sub: string }> = {
  chat: { title: "对话模型", sub: "添加多个模型，指定唯一默认模型" },
  stt: { title: "语音转文字", sub: "供助手输入框的麦克风使用" },
  tts: { title: "语音播报", sub: "连续对话结束后用一句简短语音汇报结果" },
};

export function AiServiceDrawer({
  mode,
  onClose,
}: {
  mode: AiServiceMode;
  onClose: () => void;
}) {
  const settings = useApp((s) => s.settings);
  const updateSetting = useApp((s) => s.updateSetting);
  const toast = useApp((s) => s.toast);

  const initial = readAiModels(settings);
  const [models, setModels] = useState<AiModelConfig[]>(initial);
  const [defaultId, setDefaultId] = useState(
    initial.some((m) => m.id === settings.ai_default)
      ? settings.ai_default
      : initial[0]?.id ?? "",
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AiModelConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testMsg, setTestMsg] = useState<Record<string, { ok: boolean; text: string }>>({});

  const sttInit = readSttConfig(settings);
  const [sttBase, setSttBase] = useState(sttInit.base);
  const [sttModel, setSttModel] = useState(sttInit.model);
  const [sttKey, setSttKey] = useState(sttInit.key);

  const ttsInit = readTtsConfig(settings);
  const [ttsProvider, setTtsProvider] = useState<TtsProvider>(ttsInit.provider);
  const [ttsBase, setTtsBase] = useState(ttsInit.base);
  const [ttsModel, setTtsModel] = useState(ttsInit.model);
  const [ttsVoice, setTtsVoice] = useState(ttsInit.voice);
  const [ttsKey, setTtsKey] = useState(ttsInit.key);
  const [ttsRate, setTtsRate] = useState(String(ttsInit.rate));

  const runTest = async (model: AiModelConfig) => {
    setTestingId(model.id);
    setTestMsg((prev) => {
      const next = { ...prev };
      delete next[model.id];
      return next;
    });
    try {
      await testAiModel(model);
      setTestMsg((prev) => ({ ...prev, [model.id]: { ok: true, text: "连接成功" } }));
    } catch (e) {
      setTestMsg((prev) => ({
        ...prev,
        [model.id]: { ok: false, text: e instanceof Error ? e.message : String(e) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const patch = (id: string, part: Partial<AiModelConfig>) => {
    setModels((list) => list.map((m) => (m.id === id ? { ...m, ...part } : m)));
  };

  const remove = (id: string) => {
    setModels((list) => {
      const next = list.filter((m) => m.id !== id);
      if (defaultId === id) setDefaultId(next[0]?.id ?? "");
      return next;
    });
    if (openId === id) setOpenId(null);
  };

  const addModel = () => {
    const item = draft;
    if (!item) return;
    if (!item.name.trim() || !item.base.trim() || !item.model.trim()) {
      toast("请填写名称、接口地址与模型", "error");
      return;
    }
    setModels((list) => [...list, item]);
    setDefaultId((cur) => cur || item.id);
    setOpenId(item.id);
    setDraft(null);
  };

  const save = async () => {
    if (mode === "chat") {
      const clean = models.filter((m) => m.name.trim() && m.base.trim() && m.model.trim());
      if (clean.length !== models.length) {
        toast("请补全名称、接口地址与模型", "error");
        return;
      }
      setSaving(true);
      try {
        const def = clean.find((m) => m.id === defaultId) ?? clean[0] ?? null;
        await updateSetting("ai_models", serializeAiModels(clean));
        await updateSetting("ai_default", def?.id ?? "");
        toast("对话模型已保存", "success");
        onClose();
      } catch (e) {
        toast(String(e), "error");
      } finally {
        setSaving(false);
      }
      return;
    }

    setSaving(true);
    try {
      if (mode === "stt") {
        await updateSetting("ai_stt_base", sttBase.trim());
        await updateSetting("ai_stt_model", sttModel.trim());
        await updateSetting("ai_stt_key", sttKey.trim());
        toast("语音转文字已保存", "success");
      } else {
        await updateSetting("tts_provider", ttsProvider);
        await updateSetting("tts_base", ttsBase.trim());
        await updateSetting("tts_model", ttsModel.trim());
        await updateSetting("tts_voice", ttsVoice.trim());
        await updateSetting("tts_key", ttsKey.trim());
        await updateSetting("tts_rate", ttsRate.trim() || "1");
        toast("语音播报已保存", "success");
      }
      onClose();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={MODE_META[mode].title}
      sub={MODE_META[mode].sub}
      drawer
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            保存
          </button>
        </>
      }
    >
      {mode === "chat" && (
        <>
      <div className="ai-model-list">
        {models.map((m) => {
          const open = openId === m.id;
          return (
            <div key={m.id} className={`ai-model-item${open ? " open" : ""}`}>
              <button
                className="ai-model-head"
                onClick={() => setOpenId(open ? null : m.id)}
              >
                <span className="ai-model-name">{m.name || "未命名模型"}</span>
                <span className="ai-model-id">{m.model || "未填写模型"}</span>
                {defaultId === m.id && <span className="ai-badge">默认</span>}
                <ChevronDown
                  size={16}
                  className={`ai-model-chevron${open ? " up" : ""}`}
                />
              </button>
              {open && (
                <div className="ai-model-body">
                  <div className="field">
                    <label>名称</label>
                    <input
                      className="input"
                      value={m.name}
                      placeholder="例如：DeepSeek 官方"
                      onChange={(e) => patch(m.id, { name: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>接口地址</label>
                    <input
                      className="input"
                      value={m.base}
                      placeholder="https://api.deepseek.com/v1"
                      onChange={(e) => patch(m.id, { base: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>模型</label>
                    <input
                      className="input"
                      value={m.model}
                      placeholder="deepseek-chat"
                      onChange={(e) => patch(m.id, { model: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>API Key</label>
                    <PasswordInput
                      value={m.key}
                      onChange={(v) => patch(m.id, { key: v })}
                      placeholder="sk-..."
                    />
                  </div>
                  <div className="ai-model-actions">
                    <button
                      className="btn sm"
                      onClick={() => runTest(m)}
                      disabled={testingId === m.id}
                    >
                      <Zap size={12} /> {testingId === m.id ? "测试中…" : "测试连接"}
                    </button>
                    <button
                      className="btn sm"
                      onClick={() => setDefaultId(m.id)}
                      disabled={defaultId === m.id}
                    >
                      <Star size={12} /> {defaultId === m.id ? "已是默认" : "设为默认"}
                    </button>
                    <button className="btn sm danger" onClick={() => remove(m.id)}>
                      <Trash2 size={12} /> 删除
                    </button>
                  </div>
                  {testMsg[m.id] && (
                    <div className={`ai-test-result${testMsg[m.id].ok ? "" : " error"}`}>
                      {testMsg[m.id].text}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {models.length === 0 && !draft && (
          <div className="ai-model-empty">还没有模型，点击下方按钮添加。</div>
        )}
      </div>

      {draft ? (
        <div className="ai-model-item open ai-model-new">
          <div className="ai-model-head" style={{ cursor: "default" }}>
            <span className="ai-model-name">{draft.name || "新模型"}</span>
            <span className="ai-model-id">{draft.model || "未填写模型"}</span>
          </div>
          <div className="ai-model-body">
            <div className="ai-chips">
              {AI_PROVIDERS.filter((p) => p.id !== "custom").map((p) => (
                <button
                  key={p.id}
                  className="ai-chip"
                  onClick={() =>
                    setDraft((d) =>
                      d ? { ...d, name: p.name, base: p.base, model: p.model } : d,
                    )
                  }
                >
                  {p.name}
                </button>
              ))}
            </div>
            <div className="field">
              <label>名称</label>
              <input
                className="input"
                value={draft.name}
                placeholder="自定义名称，便于区分多个接口"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label>接口地址</label>
              <input
                className="input"
                value={draft.base}
                placeholder="https://api.deepseek.com/v1"
                onChange={(e) => setDraft({ ...draft, base: e.target.value })}
              />
            </div>
            <div className="field">
              <label>模型</label>
              <input
                className="input"
                value={draft.model}
                placeholder="deepseek-chat"
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
            </div>
            <div className="field">
              <label>API Key</label>
              <PasswordInput
                value={draft.key}
                onChange={(v) => setDraft({ ...draft, key: v })}
                placeholder="sk-..."
              />
            </div>
            <div className="ai-model-actions">
              <button
                className="btn sm"
                onClick={() => runTest(draft)}
                disabled={testingId === draft.id}
              >
                <Zap size={12} /> {testingId === draft.id ? "测试中…" : "测试连接"}
              </button>
              <button className="btn sm" onClick={() => setDraft(null)}>
                取消
              </button>
              <button className="btn sm primary" onClick={addModel}>
                添加
              </button>
            </div>
            {testMsg[draft.id] && (
              <div className={`ai-test-result${testMsg[draft.id].ok ? "" : " error"}`}>
                {testMsg[draft.id].text}
              </div>
            )}
          </div>
        </div>
      ) : (
        <button
          className="ai-add-btn"
          onClick={() =>
            setDraft({ id: newAiModelId(), name: "", base: "", model: "", key: "" })
          }
        >
          + 添加模型
        </button>
      )}
        </>
      )}

      {mode === "stt" && (
      <div className="ai-stt first">
        <div className="ai-stt-hint">
          供助手输入框的麦克风使用，需兼容 OpenAI 的 /audio/transcriptions 接口，例如 whisper-1 或 SenseVoice。
        </div>
        <div className="field">
          <label>接口地址</label>
          <input
            className="input"
            value={sttBase}
            placeholder="https://api.openai.com/v1"
            onChange={(e) => setSttBase(e.target.value)}
          />
        </div>
        <div className="field">
          <label>语音模型</label>
          <input
            className="input"
            value={sttModel}
            placeholder="whisper-1"
            onChange={(e) => setSttModel(e.target.value)}
          />
        </div>
        <div className="field">
          <label>API Key</label>
          <PasswordInput
            value={sttKey}
            onChange={setSttKey}
            placeholder="sk-...（可留空，稍后再配）"
          />
        </div>
      </div>
      )}

      {mode === "tts" && (
      <div className="ai-stt first">
        <div className="ai-stt-hint">
          连续对话结束后用一句简短语音汇报结果。系统语音免费离线；云端需兼容 OpenAI 的
          /audio/speech 接口。
        </div>
        <div className="field">
          <label>方式</label>
          <select
            className="input"
            value={ttsProvider}
            onChange={(e) => setTtsProvider(e.target.value as TtsProvider)}
          >
            <option value="auto">自动（配置云端后优先云端）</option>
            <option value="system">系统语音</option>
            <option value="cloud">云端语音</option>
          </select>
        </div>
        <div className="field">
          <label>接口地址</label>
          <input
            className="input"
            value={ttsBase}
            placeholder="https://api.openai.com/v1"
            onChange={(e) => setTtsBase(e.target.value)}
          />
        </div>
        <div className="field">
          <label>语音模型</label>
          <input
            className="input"
            value={ttsModel}
            placeholder="tts-1"
            onChange={(e) => setTtsModel(e.target.value)}
          />
        </div>
        <div className="field">
          <label>音色</label>
          <input
            className="input"
            value={ttsVoice}
            placeholder="alloy"
            onChange={(e) => setTtsVoice(e.target.value)}
          />
        </div>
        <div className="field">
          <label>API Key</label>
          <PasswordInput
            value={ttsKey}
            onChange={setTtsKey}
            placeholder="sk-...（使用系统语音可留空）"
          />
        </div>
        <div className="field">
          <label>语速</label>
          <input
            className="input"
            type="number"
            min={0.5}
            max={2}
            step={0.1}
            value={ttsRate}
            onChange={(e) => setTtsRate(e.target.value)}
          />
        </div>
      </div>
      )}
    </Modal>
  );
}
