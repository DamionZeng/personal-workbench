import { useMemo, useState } from "react";
import { Modal, Switch } from "../../components/Common";
import type { McpDraft } from "./model";

/**
 * MCP 服务编辑器：表单状态本地维护，保存交给调用方（负责校验、连接与刷新）。
 */
export function McpEditor({
  initial,
  saving,
  onSave,
  onClose,
}: {
  initial: McpDraft;
  saving: boolean;
  onSave: (draft: McpDraft) => void | Promise<void>;
  onClose: () => void;
}) {
  const [editor, setEditor] = useState<McpDraft>(initial);

  const preview = useMemo(() => {
    if (editor.transport === "stdio") {
      const args = editor.argsText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .join(" ");
      return `${editor.command} ${args}`.trim();
    }
    return editor.url.trim();
  }, [editor]);

  return (
    <Modal
      title={editor.id ? "配置 MCP 服务" : "添加 MCP 服务"}
      sub="stdio 会在本机启动命令；HTTP 会访问远程地址"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={() => onSave(editor)} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <div className="plugin-form">
        <div className="field">
          <label>名称</label>
          <input
            className="input"
            value={editor.name}
            onChange={(e) => setEditor({ ...editor, name: e.target.value })}
            placeholder="例如 filesystem"
          />
        </div>
        <div className="field">
          <label>传输方式</label>
          <div className="seg">
            <button
              className={editor.transport === "stdio" ? "on" : ""}
              onClick={() => setEditor({ ...editor, transport: "stdio" })}
            >
              stdio 本地进程
            </button>
            <button
              className={editor.transport === "http" ? "on" : ""}
              onClick={() => setEditor({ ...editor, transport: "http" })}
            >
              HTTP / HTTPS
            </button>
          </div>
        </div>

        {editor.transport === "stdio" ? (
          <>
            <div className="field">
              <label>启动命令</label>
              <input
                className="input"
                value={editor.command}
                onChange={(e) => setEditor({ ...editor, command: e.target.value })}
                placeholder="npx"
              />
            </div>
            <div className="field">
              <label>参数（每行一个）</label>
              <textarea
                className="textarea"
                value={editor.argsText}
                onChange={(e) => setEditor({ ...editor, argsText: e.target.value })}
                placeholder={"-y\n@modelcontextprotocol/server-filesystem\nD:\\Documents"}
              />
            </div>
            <div className="field">
              <label>环境变量（KEY=VALUE，每行一个）</label>
              <textarea
                className="textarea"
                value={editor.envText}
                onChange={(e) => setEditor({ ...editor, envText: e.target.value })}
                placeholder={"API_KEY=\nROOT="}
              />
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <label>远程地址</label>
              <input
                className="input"
                value={editor.url}
                onChange={(e) => setEditor({ ...editor, url: e.target.value })}
                placeholder="https://example.com/mcp"
              />
            </div>
            <div className="field">
              <label>请求头（Header=Value，每行一个）</label>
              <textarea
                className="textarea"
                value={editor.headersText}
                onChange={(e) => setEditor({ ...editor, headersText: e.target.value })}
                placeholder={"Authorization=Bearer ..."}
              />
            </div>
          </>
        )}

        <div className="plugin-form-row">
          <Switch
            on={editor.auto_approve}
            onChange={(v) => setEditor({ ...editor, auto_approve: v })}
          />
          <div>
            <div>自动放行</div>
            <div className="tiny muted">开启后该服务的工具不再逐次询问，请只对可信服务开启</div>
          </div>
        </div>
        <div className="plugin-form-row">
          <Switch
            on={editor.connectAfter}
            onChange={(v) => setEditor({ ...editor, connectAfter: v })}
          />
          <div>
            <div>保存后立即连接</div>
            <div className="tiny muted">连接后会拉取工具列表并缓存</div>
          </div>
        </div>

        <div className="plugin-preview">
          <div className="tiny muted">将执行 / 访问</div>
          <code>{preview || "（尚未填写）"}</code>
        </div>
      </div>
    </Modal>
  );
}
