import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";

interface Props {
  /** 助手回复文本 */
  text?: string;
  /** 备忘正文 */
  body?: string;
  titles?: { id: string; title: string }[];
  onOpen?: (id: string) => void;
  onCreate?: (title: string) => Promise<void> | void;
}

export const Markdown = memo(function Markdown({ text, body, titles, onOpen, onCreate }: Props) {
  const source = text ?? body ?? "";
  const byTitle = new Map((titles ?? []).map((t) => [t.title.toLowerCase(), t.id]));
  const prepared = source.replace(/\[\[([^\]\n]+)\]\]/g, (_m, raw: string) => {
    const title = raw.trim();
    return `[${title}](#wiki:${encodeURIComponent(title)})`;
  });

  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith("#wiki:")) {
              const title = decodeURIComponent(href.slice(6));
              const id = byTitle.get(title.toLowerCase());
              return (
                <span
                  className={`wikilink${id ? "" : " missing"}`}
                  onClick={() => {
                    if (id) onOpen?.(id);
                    else onCreate?.(title);
                  }}
                >
                  {title}
                </span>
              );
            }
            return (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  if (href) openUrl(href).catch(() => undefined);
                }}
              >
                {children}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="md-table">
              <table>{children}</table>
            </div>
          ),
          input: ({ type, checked }) =>
            type === "checkbox" ? (
              <span className={`md-check${checked ? " on" : ""}`}>✓</span>
            ) : null,
        }}
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
});
