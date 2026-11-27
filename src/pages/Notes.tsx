import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, DragEvent } from "react";
import { Eye, FileText, Pin, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { Note } from "../types";
import { cn, relativeTime, tagClass, useDebounced } from "../utils";
import { ContextMenu, Empty, TagPicker } from "../components/Common";
import { Markdown } from "../components/Markdown";

const MAX_IMAGE = 10 * 1024 * 1024;

function fileExt(file: File): string {
  const fromName = file.name.includes(".") ? file.name.split(".").pop() ?? "" : "";
  if (fromName) return fromName.toLowerCase();
  return (file.type.split("/")[1] || "png").toLowerCase();
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

export function Notes() {
  const activeNoteId = useApp((s) => s.activeNoteId);
  const setActiveNoteId = useApp((s) => s.setActiveNoteId);
  const tags = useApp((s) => s.tags);
  const refreshMeta = useApp((s) => s.refreshMeta);
  const notesVersion = useApp((s) => s.versions.notes);
  const toast = useApp((s) => s.toast);

  const [filterView, setFilterView] = useState<"all" | "pinned" | "trash">("all");
  const [qInput, setQInput] = useState("");
  const q = useDebounced(qInput);
  const [notes, setNotes] = useState<Note[]>([]);
  const [note, setNote] = useState<Note | null>(null);
  const [body, setBody] = useState("");
  const [noteTags, setNoteTags] = useState<string[]>([]);
  const [mode, setMode] = useState<"edit" | "split" | "preview">("split");
  const [titles, setTitles] = useState<{ id: string; title: string }[]>([]);
  const [links, setLinks] = useState<{ outgoing: any[]; backlinks: any[] } | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; id?: string } | null>(null);
  const [savedAt, setSavedAt] = useState("");
  const [dirty, setDirty] = useState(false);

  const noteRef = useRef<Note | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const insertMarkdown = (text: string) => {
    const ta = textareaRef.current;
    const start = ta ? ta.selectionStart : body.length;
    const end = ta ? ta.selectionEnd : body.length;
    const next = body.slice(0, start) + text + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      if (!ta) return;
      ta.focus();
      const pos = start + text.length;
      ta.setSelectionRange(pos, pos);
    });
  };

  const insertImages = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    const snippets: string[] = [];
    for (const file of images) {
      if (file.size > MAX_IMAGE) {
        toast("图片不能超过 10MB", "error");
        continue;
      }
      try {
        const ext = fileExt(file);
        if (!["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) {
          toast("不支持的图片格式", "error");
          continue;
        }
        const data = await readBase64(file);
        const res = await api.noteSaveImage(data, ext);
        snippets.push(`\n![${file.name || "图片"}](asset://${res.name})\n`);
      } catch (e) {
        toast(String(e), "error");
      }
    }
    if (snippets.length) insertMarkdown(snippets.join(""));
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.some((f) => f.type.startsWith("image/"))) return;
    e.preventDefault();
    insertImages(files);
  };

  const onDrop = (e: DragEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.some((f) => f.type.startsWith("image/"))) return;
    e.preventDefault();
    insertImages(files);
  };

  const loadList = async (): Promise<Note[]> => {
    try {
      const res = await api.noteList({ view: filterView, q: q.trim() });
      setNotes(res);
      return res;
    } catch (e) {
      toast(String(e), "error");
      return [];
    }
  };

  const openNote = async (id: string) => {
    try {
      const n = await api.noteGet(id);
      setNote(n);
      noteRef.current = n;
      setBody(n.body);
      setNoteTags(n.tags ?? []);
      setDirty(false);
      setSavedAt("");
      api.noteLinks(id).then(setLinks).catch(() => setLinks(null));
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const refreshTitles = () => {
    api.noteTitles().then(setTitles).catch(() => undefined);
  };

  useEffect(() => {
    refreshTitles();
  }, [notesVersion]);

  useEffect(() => {
    let alive = true;
    loadList().then((list) => {
      if (!alive) return;
      if (activeNoteId) {
        if (activeNoteId !== noteRef.current?.id) openNote(activeNoteId);
      } else if (!noteRef.current && list.length > 0) {
        setActiveNoteId(list[0].id);
      }
    });
    return () => {
      alive = false;
    };
  }, [filterView, q, notesVersion]);

  useEffect(() => {
    if (activeNoteId && activeNoteId !== noteRef.current?.id) {
      openNote(activeNoteId);
    }
  }, [activeNoteId]);

  // 自动保存
  useEffect(() => {
    if (!note) return;
    const matches = body === note.body && JSON.stringify(noteTags) === JSON.stringify(note.tags ?? []);
    if (matches) {
      setDirty(false);
      return;
    }
    setDirty(true);
    const timer = window.setTimeout(async () => {
      try {
        const updated = await api.noteUpdate(note.id, body, noteTags);
        setNote(updated);
        noteRef.current = updated;
        setSavedAt(new Date().toTimeString().slice(0, 5));
        setDirty(false);
        loadList();
        refreshTitles();
        api.noteLinks(note.id).then(setLinks).catch(() => undefined);
        refreshMeta();
      } catch (e) {
        toast(String(e), "error");
      }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [body, noteTags]);

  const createNote = async (initial = "") => {
    try {
      const n = await api.noteCreate(initial);
      setFilterView("all");
      await loadList();
      setActiveNoteId(n.id);
      setNote(n);
      noteRef.current = n;
      setBody(n.body);
      setNoteTags(n.tags ?? []);
      refreshTitles();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const remove = async () => {
    if (!note) return;
    await api.noteDelete(note.id);
    noteRef.current = null;
    setNote(null);
    setActiveNoteId(null);
    setBody("");
    setLinks(null);
    await loadList();
    refreshTitles();
  };

  const removeById = async (id: string) => {
    try {
      await api.noteDelete(id);
      if (noteRef.current?.id === id) {
        noteRef.current = null;
        setNote(null);
        setActiveNoteId(null);
        setBody("");
        setLinks(null);
      }
      await loadList();
      refreshTitles();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const restore = async () => {
    if (!note) return;
    await api.noteRestore(note.id);
    await loadList();
    toast("备忘已恢复", "success");
  };

  const openWiki = (id: string) => {
    setActiveNoteId(id);
  };

  const createWiki = async (title: string) => {
    const initial = `# ${title}\n\n`;
    const n = await api.noteCreate(initial);
    await loadList();
    refreshTitles();
    setActiveNoteId(n.id);
    openNote(n.id);
  };

  const readOnly = !!note?.deleted_at;
  const title = note?.title || "无标题";
  const [titleEdit, setTitleEdit] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  const commitTitle = () => {
    setTitleEdit(false);
    if (!note || readOnly) return;
    const next = titleDraft.trim();
    if (!next || next === (note.title || "")) return;
    const lines = body.split("\n");
    const idx = lines.findIndex((l) => /^#\s+/.test(l.trim()));
    if (idx >= 0) lines[idx] = `# ${next}`;
    else lines.unshift(`# ${next}`, "");
    setBody(lines.join("\n"));
  };
  const ctxNote = ctx?.id ? notes.find((n) => n.id === ctx.id) : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>备忘</h1>
        </div>
        <div className="spacer" />
        <button className="btn primary" onClick={() => createNote("")}>
          <Plus size={14} /> 新建备忘
        </button>
      </div>

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            { label: "新建备忘", icon: <Plus size={13} />, onClick: () => createNote("") },
            ...(ctxNote && !ctxNote.deleted_at
              ? [
                  {
                    label: "删除备忘",
                    icon: <Trash2 size={13} />,
                    danger: true,
                    onClick: () => removeById(ctxNote.id),
                  },
                ]
              : []),
          ]}
        />
      )}

      <div className="page-body">
        <div className="notes-layout">
          <div
            className="notes-list"
            onContextMenu={(e) => {
              e.preventDefault();
              setCtx({ x: e.clientX, y: e.clientY });
            }}
          >
            <div className="notes-list-head">
              <div style={{ position: "relative", marginBottom: 8 }}>
                <Search size={14} style={{ position: "absolute", left: 10, top: 11, color: "var(--ink-3)" }} />
                <input
                  className="input"
                  style={{ paddingLeft: 30, height: 34 }}
                  placeholder="搜索备忘…"
                  value={qInput}
                  onChange={(e) => setQInput(e.target.value)}
                />
              </div>
              <div className="seg" style={{ width: "100%" }}>
                {[
                  ["all", "全部"],
                  ["pinned", "已固定"],
                  ["trash", "回收站"],
                ].map(([k, label]) => (
                  <button
                    key={k}
                    className={filterView === k ? "on" : ""}
                    style={{ flex: 1 }}
                    onClick={() => setFilterView(k as any)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="notes-items">
              {notes.length === 0 ? (
                <Empty title="没有备忘" hint="右键列表空白处新建" />
              ) : (
                notes.map((n) => (
                  <div
                    key={n.id}
                    className={cn("note-item", note?.id === n.id && "active")}
                    onClick={() => setActiveNoteId(n.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCtx({ x: e.clientX, y: e.clientY, id: n.id });
                    }}
                  >
                    <div className="t">
                      {n.pinned === 1 && <Pin size={11} />}
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {n.title || "无标题"}
                      </span>
                    </div>
                    <div className="s">{n.summary || "（空白备忘）"}</div>
                    <div className="tiny muted" style={{ marginTop: 3 }}>
                      {relativeTime(n.updated_at)}
                      {n.tags?.map((t) => (
                        <span key={t} className={tagClass(t)} style={{ marginLeft: 5 }}>
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="notes-editor">
            {note ? (
              <>
                <div className="editor-head">
                  <FileText size={15} style={{ color: "var(--ink-3)" }} />
                  {titleEdit && !readOnly ? (
                    <input
                      className="input note-title-input grow"
                      autoFocus
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={commitTitle}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitTitle();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setTitleEdit(false);
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="note-title-btn grow"
                      disabled={readOnly}
                      title={readOnly ? undefined : "点击修改标题"}
                      onClick={() => {
                        setTitleDraft(note.title || "");
                        setTitleEdit(true);
                      }}
                    >
                      {title}
                    </button>
                  )}
                  <span className="tiny muted">
                    {readOnly ? "已删除" : dirty ? "编辑中…" : savedAt ? `已保存 ${savedAt}` : "自动保存"}
                  </span>
                  <div className="seg">
                    {[
                      ["edit", "编辑"],
                      ["split", "分栏"],
                      ["preview", "预览"],
                    ].map(([k, label]) => (
                      <button
                        key={k}
                        className={mode === k ? "on" : ""}
                        onClick={() => setMode(k as any)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {!readOnly && (
                    <button
                      className="icon-btn"
                      title={note.pinned ? "取消固定" : "固定"}
                      onClick={async () => {
                        await api.notePin(note.id, !note.pinned);
                        const n = { ...note, pinned: note.pinned ? 0 : 1 };
                        setNote(n);
                        noteRef.current = n;
                        loadList();
                      }}
                    >
                      <Pin size={15} style={{ color: note.pinned ? "var(--accent)" : undefined }} />
                    </button>
                  )}
                  {readOnly ? (
                    <button className="btn sm" onClick={restore}>
                      <RotateCcw size={13} /> 恢复
                    </button>
                  ) : (
                    <button className="icon-btn danger" title="删除" onClick={remove}>
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>

                <div className={cn("editor-body", mode === "preview" && "only-preview")}>
                  {mode !== "preview" && (
                    <textarea
                      ref={textareaRef}
                      value={body}
                      readOnly={readOnly}
                      placeholder="开始记录… 输入 [[标题]] 链接备忘，可粘贴或拖入图片（≤10MB）"
                      onChange={(e) => setBody(e.target.value)}
                      onPaste={onPaste}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
                      }}
                      onDrop={onDrop}
                    />
                  )}
                  {mode !== "edit" && (
                    <div className="editor-preview">
                      <Markdown body={body} titles={titles} onOpen={openWiki} onCreate={createWiki} />
                    </div>
                  )}
                </div>

                <div style={{ padding: "8px 16px", borderTop: "1px solid var(--line)" }}>
                  <TagPicker tags={noteTags} suggestions={tags} onChange={setNoteTags} placement="above" />
                </div>

                <div className="note-footer">
                  <span>{(links?.outgoing.length ?? 0)} 条出链</span>
                  {links?.outgoing.map((o) => (
                    <span
                      key={o.title}
                      className={cn("tag", !o.exists && "muted")}
                      style={{ cursor: "pointer" }}
                      onClick={() => (o.exists ? openWiki(o.id) : createWiki(o.title))}
                    >
                      {o.title}
                    </span>
                  ))}
                  <span>{(links?.backlinks.length ?? 0)} 条反向链接</span>
                  {links?.backlinks.map((b) => (
                    <span key={b.id} className={tagClass(b.title)} style={{ cursor: "pointer" }} onClick={() => openWiki(b.id)}>
                      {b.title}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <Empty title="选择或新建一条备忘" hint="左侧选择，或右键列表空白处新建" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
