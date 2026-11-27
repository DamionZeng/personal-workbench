import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  File,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  Table2,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type {
  ResourceFile,
  SheetColumn,
  SheetPayload,
  SheetSearchResult,
  SheetTable,
} from "../types";
import { Confirm, ContextMenu, Empty, Modal } from "../components/Common";

const PAGE_SIZE = 100;

function fmtSize(n: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fileIcon(ext: string) {
  if (["xlsx", "xls", "csv", "numbers"].includes(ext)) return <FileSpreadsheet size={18} />;
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"].includes(ext)) return <FileImage size={18} />;
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return <FileArchive size={18} />;
  if (["txt", "md", "pdf", "doc", "docx", "json", "log"].includes(ext)) return <FileText size={18} />;
  return <File size={18} />;
}

function base64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

type ImportedSheet = {
  title: string;
  columns: SheetColumn[];
  rows: Record<string, string>[];
};

type SheetConflict = { parsed: ImportedSheet; existing: SheetTable };
type FileConflict = { path: string; existing: ResourceFile; name: string };

/** 将二维表格解析为列定义与数据行（首行作为表头） */
function parseSheetMatrix(matrix: string[][], title: string): ImportedSheet | null {
  const rows = matrix.filter((r) => (r ?? []).some((c) => String(c ?? "").trim() !== ""));
  if (rows.length === 0) return null;
  const header = rows[0] ?? [];
  const width = Math.min(30, Math.max(1, ...rows.map((r) => (r ?? []).length)));
  const columns: SheetColumn[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < width; i++) {
    let name = String(header[i] ?? "").trim() || `列 ${i + 1}`;
    if (seen.has(name)) name = `${name} (${i + 1})`;
    seen.add(name);
    columns.push({ key: `c${i + 1}`, name: name.slice(0, 40), type: "text" });
  }
  const body = rows.slice(1, 5001);
  columns.forEach((col, i) => {
    const vals = body.map((r) => String(r?.[i] ?? "").trim()).filter((v) => v !== "");
    if (vals.length === 0) return;
    if (vals.every((v) => /^-?\d+(\.\d+)?$/.test(v))) col.type = "number";
    else if (vals.every((v) => /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(v))) col.type = "date";
  });
  const outRows = body.map((r) => {
    const cells: Record<string, string> = {};
    columns.forEach((col, i) => {
      const v = String(r?.[i] ?? "").trim();
      if (v) cells[col.key] = v;
    });
    return cells;
  });
  return { title, columns, rows: outRows };
}

async function readSheetMatrix(path: string, b64: string): Promise<string[][]> {
  const XLSX = await import("xlsx");
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  let wb;
  if (ext === "csv" || ext === "txt") {
    const bytes = new Uint8Array(base64ToBuffer(b64));
    let text = new TextDecoder("utf-8").decode(bytes);
    if (text.includes("\uFFFD")) {
      try {
        text = new TextDecoder("gbk").decode(bytes);
      } catch {
        /* ignore */
      }
    }
    wb = XLSX.read(text, { type: "string" });
  } else {
    wb = XLSX.read(base64ToBuffer(b64), { type: "array" });
  }
  const first = wb.SheetNames[0];
  const ws = first ? wb.Sheets[first] : null;
  if (!ws) throw new Error("没有可读取的工作表");
  return XLSX.utils.sheet_to_json(ws, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: false,
  }) as unknown as string[][];
}

function withSuffix(name: string, n: number): string {
  const i = name.lastIndexOf(".");
  if (i <= 0) return `${name} (${n})`;
  return `${name.slice(0, i)} (${n})${name.slice(i)}`;
}

function suggestFileName(base: string, used: Set<string>): string {
  let n = 2;
  let name = withSuffix(base, n);
  while (used.has(name.toLowerCase())) name = withSuffix(base, ++n);
  return name;
}

function suggestTableName(base: string, tables: SheetTable[]): string {
  let n = 2;
  let name = `${base} (${n})`;
  while (tables.some((t) => t.title.toLowerCase() === name.toLowerCase())) {
    name = `${base} (${++n})`;
  }
  return name;
}

function highlight(text: string, key: string) {
  const k = key.trim().toLowerCase();
  if (!k) return text;
  const i = text.toLowerCase().indexOf(k);
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + k.length)}</mark>
      {text.slice(i + k.length)}
    </>
  );
}

export function Resources() {
  const seed = useApp((s) => s.resourceSeed);
  const setResourceSeed = useApp((s) => s.setResourceSeed);
  const [tab, setTab] = useState<"sheets" | "files">(seed?.tab ?? "sheets");
  const [focus, setFocus] = useState(seed);

  useEffect(() => {
    if (!seed) return;
    setTab(seed.tab);
    setFocus(seed);
    setResourceSeed(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  return (
    <div className="page">
      <div className="page-head" style={{ maxWidth: 1000, width: "100%", margin: "0 auto 18px" }}>
        <div>
          <h1>资料</h1>
          <p>结构化表格 · 本地文件索引</p>
        </div>
        <div className="spacer" />
        <div className="seg">
          <button className={tab === "sheets" ? "on" : ""} onClick={() => setTab("sheets")}>
            <Table2 size={13} /> 表格
          </button>
          <button className={tab === "files" ? "on" : ""} onClick={() => setTab("files")}>
            <FolderOpen size={13} /> 文件
          </button>
        </div>
      </div>

      <div className="page-body">
        <div style={{ maxWidth: 1000, margin: "0 auto" }}>
          {tab === "sheets" ? (
            <SheetsPanel
              focus={focus?.tab === "sheets" ? focus : undefined}
              onFocusConsumed={() => setFocus(null)}
            />
          ) : (
            <FilesPanel
              focus={focus?.tab === "files" ? focus : undefined}
              onFocusConsumed={() => setFocus(null)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- 表格列表 ---------------- */

function SheetsPanel({
  focus,
  onFocusConsumed,
}: {
  focus?: { id?: string; q?: string };
  onFocusConsumed?: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const [tables, setTables] = useState<SheetTable[]>([]);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SheetSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [detail, setDetail] = useState<{ table: SheetTable; q: string } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [confirmDel, setConfirmDel] = useState<SheetTable | null>(null);
  const [importing, setImporting] = useState(false);
  const [conflict, setConflict] = useState<SheetConflict | null>(null);
  const [conflictName, setConflictName] = useState("");
  const [queue, setQueue] = useState<SheetConflict[]>([]);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);

  const load = async (): Promise<SheetTable[]> => {
    try {
      const list = await api.sheetList();
      setTables(list);
      return list;
    } catch (e) {
      toast(String(e), "error");
      return [];
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const appliedFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focus?.id || appliedFocus.current === focus.id) return;
    const target = tables.find((t) => t.id === focus.id);
    if (!target) return;
    appliedFocus.current = focus.id;
    setDetail({ table: target, q: focus.q ?? "" });
    onFocusConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, tables]);

  useEffect(() => {
    const key = q.trim();
    if (!key) {
      setResults(tables);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .sheetSearch(key)
        .then(setResults)
        .catch((e) => toast(String(e), "error"))
        .finally(() => setSearching(false));
    }, 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, tables]);

  const createTable = async () => {
    try {
      const created = await api.sheetCreate(newTitle.trim() || "未命名表格");
      setNewOpen(false);
      setNewTitle("");
      await load();
      setDetail({ table: created, q: "" });
      toast("已创建表格", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const removeTable = async (table: SheetTable) => {
    try {
      await api.sheetDelete(table.id);
      if (detail?.table.id === table.id) setDetail(null);
      await load();
      toast("已移入回收站", "info");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const startConflict = (c: SheetConflict, list: SheetTable[] = tables) => {
    setConflict(c);
    setConflictName(suggestTableName(c.existing.title, list));
  };

  const nextConflict = async () => {
    const list = await load();
    const [head, ...rest] = queue;
    if (head) {
      setQueue(rest);
      startConflict(head, list);
    } else {
      setQueue([]);
      setConflict(null);
    }
  };

  const replaceConflict = async () => {
    if (!conflict) return;
    try {
      await api.sheetReplace(conflict.existing.id, conflict.parsed.columns, conflict.parsed.rows);
      toast(`已替换「${conflict.existing.title}」`, "success");
      await nextConflict();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const renameConflict = async () => {
    if (!conflict) return;
    const name = conflictName.trim() || `${conflict.existing.title} (2)`;
    try {
      await api.sheetImport(name, conflict.parsed.columns, conflict.parsed.rows);
      toast(`已保留为「${name}」`, "success");
      await nextConflict();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const importSheets = async () => {
    if (importing) return;
    try {
      const picked = await open({
        multiple: true,
        title: "从本地导入表格",
        filters: [{ name: "表格文件", extensions: ["xlsx", "xls", "csv", "ods"] }],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      if (paths.length === 0) return;
      setImporting(true);
      const current = await load();
      const used = new Set(current.map((t) => t.title.toLowerCase()));
      const conflicts: SheetConflict[] = [];
      const fails: string[] = [];
      let ok = 0;
      for (const path of paths) {
        const fileName = path.split(/[\\/]/).pop() || "未命名";
        const title = fileName.replace(/\.[^.]+$/, "");
        try {
          const b64 = await api.readFileBase64(path);
          const matrix = await readSheetMatrix(path, b64);
          const parsed = parseSheetMatrix(matrix, title);
          if (!parsed) throw new Error("内容为空");
          const existing = current.find((t) => t.title.toLowerCase() === title.toLowerCase());
          if (existing) {
            conflicts.push({ parsed, existing });
            continue;
          }
          await api.sheetImport(parsed.title, parsed.columns, parsed.rows);
          used.add(parsed.title.toLowerCase());
          ok += 1;
        } catch (e) {
          fails.push(`${fileName}: ${String(e)}`);
        }
      }
      await load();
      if (ok > 0) {
        toast(
          fails.length > 0 ? `已导入 ${ok} 个表格，${fails.length} 个失败` : `已导入 ${ok} 个表格`,
          "success",
        );
      } else if (fails.length > 0) {
        toast(fails[0], "error");
      }
      if (conflicts.length > 0) {
        setQueue(conflicts.slice(1));
        startConflict(conflicts[0]);
      }
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setImporting(false);
    }
  };

  if (detail) {
    return (
      <SheetDetail
        table={detail.table}
        initialQuery={detail.q}
        onBack={() => setDetail(null)}
      />
    );
  }

  const hasTables = tables.length > 0;

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        setCtx({ x: e.clientX, y: e.clientY });
      }}
    >
      {hasTables && (
        <div className="res-toolbar">
          <div className="res-search">
            <Search size={14} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索表名或表内数据"
            />
          </div>
          <span className="tiny muted">
            {searching ? "搜索中…" : q.trim() ? `${results.length} 个结果` : `${tables.length} 张表`}
          </span>
          <div className="spacer" />
          <button className="btn sm" onClick={importSheets} disabled={importing}>
            <Upload size={13} /> {importing ? "导入中…" : "从本地导入"}
          </button>
        </div>
      )}

      {!hasTables ? (
        <div className="res-empty-hero">
          <div className="res-empty-icon">
            <Table2 size={26} />
          </div>
          <div className="res-empty-title">还没有表格</div>
          <div className="res-empty-hint">从本地导入 Excel / CSV，或新建一张空表</div>
          <div className="res-empty-actions">
            <button className="btn primary" onClick={importSheets} disabled={importing}>
              <Upload size={14} /> {importing ? "导入中…" : "从本地导入"}
            </button>
            <button
              className="btn"
              onClick={() => {
                setNewTitle("");
                setNewOpen(true);
              }}
            >
              <Plus size={14} /> 新建表格
            </button>
          </div>
        </div>
      ) : results.length === 0 ? (
        <Empty title="没有匹配的表格" hint="换个关键词，或检查数据是否已导入" />
      ) : (
        <div className="res-card-grid">
          {results.map((t) => (
            <div
              key={t.id}
              className="res-table-card"
              onClick={() => setDetail({ table: t, q: q.trim() })}
            >
              <div className="res-table-card-top">
                <span className="res-table-card-icon">
                  <Table2 size={17} />
                </span>
                <button
                  className="icon-btn res-row-del"
                  title="删除表格"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDel(t);
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="res-table-card-name">{t.title}</div>
              <div className="res-table-card-meta">
                {t.row_count} 行 · {t.columns.length} 列
              </div>
              {t.match && (
                <div className="res-table-card-match" title={t.match.value}>
                  <span>{t.match.column}</span> {t.match.value}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            {
              label: "新建表格",
              icon: <Plus size={13} />,
              onClick: () => {
                setNewTitle("");
                setNewOpen(true);
              },
            },
            {
              label: "从本地导入表格",
              icon: <Upload size={13} />,
              onClick: importSheets,
            },
          ]}
        />
      )}

      {newOpen && (
        <Modal
          title="新建表格"
          sub="创建后可在详情页查看数据"
          onClose={() => setNewOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setNewOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={createTable}>
                创建
              </button>
            </>
          }
        >
          <div className="field">
            <label>名称</label>
            <input
              className="input"
              autoFocus
              value={newTitle}
              placeholder="例如：服务器清单"
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && createTable()}
            />
          </div>
        </Modal>
      )}

      {conflict && (
        <Modal
          title="发现同名表格"
          sub={`已存在「${conflict.existing.title}」，${conflict.existing.row_count} 行`}
          onClose={nextConflict}
          footer={
            <>
              <button className="btn" onClick={nextConflict}>
                跳过
              </button>
              <button className="btn" onClick={renameConflict}>
                用新名称保留
              </button>
              <button className="btn primary" onClick={replaceConflict}>
                替换
              </button>
            </>
          }
        >
          <div className="tiny muted" style={{ marginBottom: 12 }}>
            替换会覆盖原表的结构与数据；也可以改名保留为一张新表。
          </div>
          <div className="field">
            <label>新名称</label>
            <input
              className="input"
              value={conflictName}
              onChange={(e) => setConflictName(e.target.value)}
            />
          </div>
        </Modal>
      )}

      {confirmDel && (
        <Confirm
          title="删除表格"
          message={`「${confirmDel.title}」将移入回收站，30 天内可以恢复。`}
          confirmText="删除"
          danger
          onConfirm={() => removeTable(confirmDel)}
          onClose={() => setConfirmDel(null)}
        />
      )}
    </div>
  );
}

/* ---------------- 表格详情（只读） ---------------- */

function SheetDetail({
  table,
  initialQuery = "",
  onBack,
}: {
  table: SheetTable;
  initialQuery?: string;
  onBack: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const [data, setData] = useState<SheetPayload | null>(null);
  const [q, setQ] = useState(initialQuery);
  const [page, setPage] = useState(1);

  useEffect(() => {
    let alive = true;
    api
      .sheetGet(table.id)
      .then((d) => {
        if (alive) setData(d);
      })
      .catch((e) => toast(String(e), "error"));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table.id]);

  useEffect(() => {
    setPage(1);
  }, [q]);

  const columns = data?.table.columns ?? table.columns;
  const allRows = data?.rows ?? [];

  const filtered = useMemo(() => {
    const key = q.trim().toLowerCase();
    if (!key) return allRows;
    return allRows.filter((r) =>
      columns.some((c) => String(r.cells[c.key] ?? "").toLowerCase().includes(key)),
    );
  }, [allRows, columns, q]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <div className="sheet-detail">
      <div className="sheet-detail-head">
        <button className="icon-btn" title="返回" onClick={onBack}>
          <ArrowLeft size={18} />
        </button>
        <div className="sheet-detail-title">
          <h2>{data?.table.title ?? table.title}</h2>
          <span className="tiny muted">
            {allRows.length} 行 · {columns.length} 列 · 只读
          </span>
        </div>
        <div className="spacer" />
        <div className="res-search">
          <Search size={14} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="在表格内查找"
          />
        </div>
      </div>

      <div className="sheet-view-flat">
        <div className="sheet-view-wrap">
          <table className="sheet-view">
            <thead>
              <tr>
                <th className="idx">#</th>
                {columns.map((c) => (
                  <th key={c.key}>{c.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row, i) => (
                <tr key={row.id}>
                  <td className="idx">{(current - 1) * PAGE_SIZE + i + 1}</td>
                  {columns.map((c) => {
                    const value = String(row.cells[c.key] ?? "");
                    return (
                      <td key={c.key} className={c.type === "number" ? "num" : undefined}>
                        {value ? highlight(value, q) : <span className="dim">—</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {data && filtered.length === 0 && (
            <div className="sheet-view-empty">
              {q.trim() ? "没有匹配的数据" : "这张表还没有数据"}
            </div>
          )}
          {!data && <div className="sheet-view-empty">加载中…</div>}
        </div>
        <div className="sheet-pager">
          <span className="tiny muted">
            {q.trim() ? `匹配 ${filtered.length} 行` : `共 ${allRows.length} 行`}
          </span>
          <div className="spacer" />
          <button
            className="btn sm"
            disabled={current <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft size={13} />
          </button>
          <span className="tiny muted">
            {current} / {pages}
          </span>
          <button
            className="btn sm"
            disabled={current >= pages}
            onClick={() => setPage((p) => Math.min(pages, p + 1))}
          >
            <ChevronRight size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 文件 ---------------- */

function FilesPanel({
  focus,
  onFocusConsumed,
}: {
  focus?: { q?: string };
  onFocusConsumed?: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const [files, setFiles] = useState<ResourceFile[]>([]);
  const [q, setQ] = useState(focus?.q ?? "");
  const [edit, setEdit] = useState<ResourceFile | null>(null);
  const [editName, setEditName] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [confirmDel, setConfirmDel] = useState<ResourceFile | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; file?: ResourceFile } | null>(null);
  const [importing, setImporting] = useState(false);
  const [conflict, setConflict] = useState<FileConflict | null>(null);
  const [conflictName, setConflictName] = useState("");
  const [queue, setQueue] = useState<FileConflict[]>([]);

  const load = async (): Promise<ResourceFile[]> => {
    try {
      const list = await api.fileList();
      setFiles(list);
      return list;
    } catch (e) {
      toast(String(e), "error");
      return [];
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!focus) return;
    setQ(focus.q ?? "");
    onFocusConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const filtered = useMemo(() => {
    const key = q.trim().toLowerCase();
    if (!key) return files;
    return files.filter(
      (f) =>
        f.name.toLowerCase().includes(key) ||
        f.path.toLowerCase().includes(key) ||
        f.notes.toLowerCase().includes(key),
    );
  }, [files, q]);

  const startConflict = (c: FileConflict, list: ResourceFile[]) => {
    setConflict(c);
    const used = new Set(list.map((f) => f.name.toLowerCase()));
    setConflictName(suggestFileName(c.existing.name, used));
  };

  const nextConflict = async () => {
    const list = await load();
    const [head, ...rest] = queue;
    if (head) {
      setQueue(rest);
      startConflict(head, list);
    } else {
      setQueue([]);
      setConflict(null);
    }
  };

  const replaceConflict = async () => {
    if (!conflict) return;
    try {
      await api.fileUpdate(conflict.existing.id, { path: conflict.path });
      toast(`已替换「${conflict.existing.name}」`, "success");
      await nextConflict();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const renameConflict = async () => {
    if (!conflict) return;
    const name = conflictName.trim() || `${conflict.existing.name} (2)`;
    try {
      await api.fileAdd([{ path: conflict.path, name }]);
      toast(`已保留为「${name}」`, "success");
      await nextConflict();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const addFiles = async () => {
    if (importing) return;
    try {
      const picked = await open({ multiple: true, title: "从本地导入文件" });
      if (!picked) return;
      const pickedPaths = Array.isArray(picked) ? picked : [picked];
      if (pickedPaths.length === 0) return;
      setImporting(true);
      const current = await load();
      const usedNames = new Set(current.map((f) => f.name.toLowerCase()));
      const usedPaths = new Set(current.map((f) => f.path.toLowerCase()));
      const fresh: { path: string; name?: string }[] = [];
      const conflicts: FileConflict[] = [];
      for (const path of pickedPaths) {
        if (usedPaths.has(path.toLowerCase())) continue;
        const base = path.split(/[\\/]/).pop() || "未命名";
        const existing = current.find((f) => f.name.toLowerCase() === base.toLowerCase());
        if (existing) {
          conflicts.push({
            path,
            existing,
            name: suggestFileName(base, usedNames),
          });
        } else {
          fresh.push({ path });
          usedNames.add(base.toLowerCase());
          usedPaths.add(path.toLowerCase());
        }
      }
      if (fresh.length > 0) await api.fileAdd(fresh);
      await load();
      if (fresh.length > 0) toast(`已导入 ${fresh.length} 个文件`, "success");
      if (conflicts.length > 0) {
        setQueue(conflicts.slice(1));
        startConflict(conflicts[0], current);
      }
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setImporting(false);
    }
  };

  const openFile = async (f: ResourceFile) => {
    try {
      await api.fileOpen(f.id);
      load();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const reveal = async (f: ResourceFile) => {
    try {
      await api.fileReveal(f.id);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const relocate = async (f: ResourceFile) => {
    try {
      const picked = await open({ multiple: false, title: `重新定位「${f.name}」` });
      if (typeof picked !== "string" || !picked) return;
      await api.fileUpdate(f.id, { path: picked });
      await load();
      toast("路径已更新", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const openEdit = (f: ResourceFile) => {
    setEdit(f);
    setEditName(f.name);
    setEditNotes(f.notes);
  };

  const saveEdit = async () => {
    if (!edit) return;
    try {
      await api.fileUpdate(edit.id, { name: editName.trim() || edit.name, notes: editNotes });
      setEdit(null);
      await load();
      toast("已保存", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const remove = async (f: ResourceFile) => {
    try {
      await api.fileDelete(f.id);
      await load();
      toast("已移入回收站", "info");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  return (
    <div
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest(".res-file-row")) return;
        e.preventDefault();
        setCtx({ x: e.clientX, y: e.clientY });
      }}
    >
      <div className="res-toolbar">
        <div className="res-search">
          <Search size={14} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索名称、路径或备注"
          />
        </div>
        <span className="tiny muted">{filtered.length} 个文件</span>
        <div className="spacer" />
        <button className="btn sm" onClick={addFiles} disabled={importing}>
          <Upload size={13} /> {importing ? "导入中…" : "从本地导入"}
        </button>
      </div>

      {files.length === 0 ? (
        <Empty title="还没有文件" hint="从本地导入文件，仅记录路径，不会复制文件" />
      ) : filtered.length === 0 ? (
        <Empty title="没有匹配的文件" hint="换个关键词试试" />
      ) : (
        <div className="card" style={{ padding: 6 }}>
          {filtered.map((f) => (
            <div
              key={f.id}
              className="res-file-row"
              onDoubleClick={() => openFile(f)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtx({ x: e.clientX, y: e.clientY, file: f });
              }}
            >
              <span className={`res-file-ico${f.exists ? "" : " missing"}`}>{fileIcon(f.ext)}</span>
              <div className="res-file-main">
                <div className="res-file-name">
                  <span>{f.name}</span>
                  {f.ext && <span className="badge">{f.ext}</span>}
                  {!f.exists && <span className="badge p0">已失效</span>}
                </div>
                <div className="res-file-path" title={f.path}>
                  {f.path}
                  {f.notes && <span className="res-file-note"> · {f.notes}</span>}
                </div>
              </div>
              <span className="res-file-size">{fmtSize(f.size)}</span>
              <button className="icon-btn" title="打开" onClick={() => openFile(f)}>
                <ExternalLink size={15} />
              </button>
              <button className="icon-btn" title="打开所在文件夹" onClick={() => reveal(f)}>
                <FolderOpen size={15} />
              </button>
              <button
                className="icon-btn res-row-del"
                title="删除记录"
                onClick={() => setConfirmDel(f)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={
            ctx.file
              ? [
                  {
                    label: "打开",
                    icon: <ExternalLink size={13} />,
                    onClick: () => openFile(ctx.file!),
                  },
                  {
                    label: "打开所在文件夹",
                    icon: <FolderOpen size={13} />,
                    onClick: () => reveal(ctx.file!),
                  },
                  {
                    label: "重新定位",
                    icon: <Search size={13} />,
                    onClick: () => relocate(ctx.file!),
                  },
                  {
                    label: "编辑",
                    icon: <Pencil size={13} />,
                    onClick: () => openEdit(ctx.file!),
                  },
                  {
                    label: "删除",
                    icon: <Trash2 size={13} />,
                    danger: true,
                    onClick: () => setConfirmDel(ctx.file!),
                  },
                ]
              : [
                  {
                    label: "从本地导入文件",
                    icon: <Upload size={13} />,
                    onClick: addFiles,
                  },
                ]
          }
        />
      )}

      {conflict && (
        <Modal
          title="发现同名文件"
          sub={`已存在「${conflict.existing.name}」`}
          onClose={nextConflict}
          footer={
            <>
              <button className="btn" onClick={nextConflict}>
                跳过
              </button>
              <button className="btn" onClick={renameConflict}>
                用新名称保留
              </button>
              <button className="btn primary" onClick={replaceConflict}>
                替换
              </button>
            </>
          }
        >
          <div className="tiny muted" style={{ marginBottom: 12 }}>
            替换会更新原记录的路径，备注等保持不变；改名则可以同时保留两条记录。
          </div>
          <div className="field">
            <label>新名称</label>
            <input
              className="input"
              value={conflictName}
              onChange={(e) => setConflictName(e.target.value)}
            />
          </div>
        </Modal>
      )}

      {edit && (
        <Modal
          title="编辑文件"
          sub={edit.path}
          onClose={() => setEdit(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEdit(null)}>
                取消
              </button>
              <button className="btn primary" onClick={saveEdit}>
                保存
              </button>
            </>
          }
        >
          <div className="field">
            <label>名称</label>
            <input
              className="input"
              autoFocus
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
            />
          </div>
          <div className="field">
            <label>备注</label>
            <textarea
              className="input"
              rows={3}
              value={editNotes}
              placeholder="可选，仅本地保存"
              onChange={(e) => setEditNotes(e.target.value)}
            />
          </div>
        </Modal>
      )}

      {confirmDel && (
        <Confirm
          title="移除文件记录"
          message={`「${confirmDel.name}」将从资料中移除，不会删除磁盘上的文件。`}
          confirmText="移除"
          danger
          onConfirm={() => remove(confirmDel)}
          onClose={() => setConfirmDel(null)}
        />
      )}
    </div>
  );
}
