import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Circle,
  Flag,
  GripVertical,
  Inbox,
  ListChecks,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { Subtask, Task } from "../types";
import { cn, fmtDateTime, pad, parseCapture, priorityLabel, tagClass, todayStr, uid, useDebounced } from "../utils";
import {
  Checkbox,
  Confirm,
  ContextMenu,
  DatePicker,
  Empty,
  Modal,
  Select,
  TagPicker,
  TimePicker,
} from "../components/Common";

type ViewKey = "today" | "inbox" | "week" | "all" | "completed" | "trash" | "list";

const VIEWS: { key: ViewKey; label: string; icon: any }[] = [
  { key: "today", label: "今天", icon: Circle },
  { key: "inbox", label: "收件箱", icon: Inbox },
  { key: "week", label: "本周", icon: ListChecks },
  { key: "all", label: "全部", icon: ListChecks },
  { key: "completed", label: "已完成", icon: Check },
  { key: "trash", label: "回收站", icon: Trash2 },
];

const REMIND_OPTIONS = [
  { v: 0, label: "准时提醒" },
  { v: 5, label: "提前 5 分钟" },
  { v: 10, label: "提前 10 分钟" },
  { v: 30, label: "提前 30 分钟" },
  { v: 60, label: "提前 1 小时" },
  { v: 120, label: "提前 2 小时" },
  { v: 1440, label: "提前 1 天" },
  { v: 2880, label: "提前 2 天" },
  { v: 10080, label: "提前 7 天" },
];

const REPEAT_OPTIONS = [
  { v: "", label: "不重复" },
  { v: "daily", label: "每天" },
  { v: "weekdays", label: "工作日" },
  { v: "weekly", label: "每周" },
  { v: "monthly", label: "每月" },
  { v: "yearly", label: "每年" },
  { v: "custom", label: "自定义间隔…" },
];

function fullPayload(t: Task) {
  return {
    title: t.title,
    notes: t.notes,
    list_id: t.list_id,
    priority: t.priority,
    due_date: t.due_date || null,
    due_time: t.due_time || null,
    remind_offset: t.remind_offset,
    repeat_rule: t.repeat_rule || null,
    subtasks: t.subtasks ?? [],
    tags: t.tags ?? [],
  };
}

function dueText(date: string): { text: string; cls: string } {
  const today = todayStr();
  if (date < today) {
    const d = Math.round((new Date(today).getTime() - new Date(date).getTime()) / 86400000);
    return { text: `逾期 ${d} 天`, cls: "overdue" };
  }
  if (date === today) return { text: "今天", cls: "today" };
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date === todayStr(tomorrow)) return { text: "明天", cls: "" };
  return { text: date.slice(5), cls: "" };
}

export function Tasks() {
  const lists = useApp((s) => s.lists);
  const tags = useApp((s) => s.tags);
  const refreshMeta = useApp((s) => s.refreshMeta);
  const bump = useApp((s) => s.bump);
  const tasksVersion = useApp((s) => s.versions.tasks);
  const toast = useApp((s) => s.toast);
  const focusTaskId = useApp((s) => s.focusTaskId);
  const setFocusTaskId = useApp((s) => s.setFocusTaskId);
  const focusTag = useApp((s) => s.focusTag);
  const setFocusTag = useApp((s) => s.setFocusTag);

  const [view, setView] = useState<ViewKey>(focusTag ? "all" : "today");
  const [listId, setListId] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(focusTag ?? null);
  const [sort, setSort] = useState("due");
  const [qInput, setQInput] = useState("");
  const q = useDebounced(qInput);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [quick, setQuick] = useState("");
  const [detail, setDetail] = useState<Task | null>(null);
  const [listModal, setListModal] = useState<{ mode: "create" | "rename"; id?: string; name: string } | null>(null);
  const [create, setCreate] = useState<{ listId?: string; listName?: string } | null>(null);
  const [confirm, setConfirm] = useState<{ type: "task" | "purge"; id: string; name: string } | null>(null);
  const [askComplete, setAskComplete] = useState<Task | null>(null);
  const [ctx, setCtx] = useState<{
    x: number;
    y: number;
    listId?: string;
    listName?: string;
    taskId?: string;
    taskName?: string;
  } | null>(null);
  const openNewTask = (id?: string) => {
    const target = id ?? (view === "list" ? listId ?? undefined : undefined);
    setCreate({ listId: target, listName: lists.find((l) => l.id === target)?.name });
  };
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await api.taskList({
        view: view === "list" ? "list" : view,
        list_id: listId,
        tag: tagFilter,
        q: q.trim(),
        sort,
      });
      setTasks(res);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  useEffect(() => {
    load();
  }, [view, listId, tagFilter, sort, q, tasksVersion]);

  useEffect(() => {
    if (focusTag) {
      setView("all");
      setTagFilter(focusTag);
      setFocusTag(null);
    }
  }, [focusTag]);

  useEffect(() => {
    if (focusTaskId) {
      api
        .taskGet(focusTaskId)
        .then((t) => setDetail(t))
        .catch((e) => toast(String(e), "error"));
      setFocusTaskId(null);
    }
  }, [focusTaskId]);

  const requestToggle = (t: Task) => {
    if (t.status !== "done" && (t.subtasks ?? []).some((s) => !s.done)) {
      setAskComplete(t);
      return;
    }
    doToggle(t, false);
  };

  const doToggle = async (t: Task, completeSubs: boolean) => {
    setAskComplete(null);
    try {
      if (completeSubs && (t.subtasks ?? []).length > 0) {
        await api.taskUpdate(t.id, {
          ...fullPayload(t),
          subtasks: (t.subtasks ?? []).map((s) => ({ ...s, done: true })),
        });
      }
      const res = await api.taskToggle(t.id, t.status !== "done");
      if (res.next_id) toast("重复任务已生成下一实例", "success");
      if (t.status !== "done") {
        setUndo({ id: t.id, title: t.title });
        if (undoTimer.current) window.clearTimeout(undoTimer.current);
        undoTimer.current = window.setTimeout(() => setUndo(null), 5000);
      }
      bump("tasks");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const dropTask = async (target: Task) => {
    const sourceId = dragId;
    setDragId(null);
    setOverId(null);
    if (!sourceId || sourceId === target.id) return;
    const from = tasks.findIndex((t) => t.id === sourceId);
    const to = tasks.findIndex((t) => t.id === target.id);
    if (from < 0 || to < 0) return;
    const next = [...tasks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setTasks(next);

    const idx = next.findIndex((t) => t.id === moved.id);
    const prev = next[idx - 1];
    const after = next[idx + 1];
    let order: number | null;
    if (!prev && after) order = (after.sort_order ?? 0) - 1;
    else if (prev && !after) order = (prev.sort_order ?? 0) + 1;
    else if (prev && after) {
      const a = prev.sort_order ?? 0;
      const b = after.sort_order ?? 0;
      order = b - a > 0.0001 ? (a + b) / 2 : null;
    } else order = 1;

    try {
      if (order === null) {
        // 相邻任务排序值相同，按当前顺序整体重排
        await Promise.all(next.map((t, i) => api.taskReorder(t.id, i + 1)));
      } else {
        await api.taskReorder(moved.id, order);
      }
      bump("tasks");
    } catch (e) {
      toast(String(e), "error");
      load();
    }
  };

  const addQuick = async () => {
    const parsed = parseCapture(quick);
    if (!parsed.title) return;
    try {
      await api.taskCreate({
        title: parsed.title,
        priority: parsed.priority,
        due_date: parsed.due_date ?? (view === "today" ? todayStr() : null),
        tags: parsed.tags,
        list_id: listId,
      });
      setQuick("");
      bump("tasks");
      refreshMeta();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const title =
    view === "list"
      ? lists.find((l) => l.id === listId)?.name ?? "清单"
      : VIEWS.find((v) => v.key === view)?.label ?? "任务";

  const remaining = useMemo(() => tasks.filter((t) => t.status !== "done").length, [tasks]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{title}</h1>
        </div>
      </div>

      <div className="page-body">
        <div className="tasks-layout">
          <div className="tasks-side">
            <div className="nav" style={{ flex: "none" }}>
              {VIEWS.map((v) => {
                const Icon = v.icon;
                return (
                  <button
                    key={v.key}
                    className={cn("nav-item", view === v.key && "active")}
                    onClick={() => {
                      setView(v.key);
                      setListId(null);
                    }}
                  >
                    <Icon size={15} />
                    <span>{v.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="row" style={{ padding: "14px 12px 4px", justifyContent: "space-between" }}>
              <span className="section-title" style={{ margin: 0 }}>
                清单
              </span>
              <button
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                title="新建清单"
                onClick={() => setListModal({ mode: "create", name: "" })}
              >
                <Plus size={13} />
              </button>
            </div>
            {lists.map((l) => (
              <div
                key={l.id}
                className="row"
                style={{ gap: 2 }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtx({ x: e.clientX, y: e.clientY, listId: l.id, listName: l.name });
                }}
              >
                <button
                  className={cn("nav-item", view === "list" && listId === l.id && "active")}
                  style={{ flex: 1, minWidth: 0 }}
                  onClick={() => {
                    setView("list");
                    setListId(l.id);
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: "var(--line-2)",
                      flex: "0 0 auto",
                    }}
                  />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.name}</span>
                  <span className="count">{l.count}</span>
                </button>
                <button
                  className="icon-btn"
                  style={{ width: 22, height: 22 }}
                  title="重命名"
                  onClick={() => setListModal({ mode: "rename", id: l.id, name: l.name })}
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            ))}

            {tags.length > 0 && (
              <>
                <div className="section-title" style={{ padding: "14px 12px 4px", margin: 0 }}>
                  标签
                </div>
                <div className="row wrap" style={{ padding: "0 12px", gap: 5 }}>
                  {tags.slice(0, 12).map((t) => (
                    <span
                      key={t.id}
                      className={cn("tag", tagFilter === t.name && "tag-c6")}
                      style={{ cursor: "pointer" }}
                      onClick={() => setTagFilter(tagFilter === t.name ? null : t.name)}
                    >
                      {t.name}
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>

          <div
            className="tasks-main"
            onContextMenu={(e) => {
              if ((e.target as HTMLElement).closest("input, textarea")) return;
              e.preventDefault();
              setCtx({ x: e.clientX, y: e.clientY });
            }}
          >
            <div className="row" style={{ gap: 8, marginBottom: 12 }}>
              <div className="grow" style={{ position: "relative" }}>
                <Search
                  size={14}
                  style={{ position: "absolute", left: 11, top: 11, color: "var(--ink-3)" }}
                />
                <input
                  className="input"
                  style={{ paddingLeft: 32 }}
                  placeholder="搜索任务…"
                  value={qInput}
                  onChange={(e) => setQInput(e.target.value)}
                />
              </div>
              {tagFilter && (
                <button className="btn sm" onClick={() => setTagFilter(null)}>
                  #{tagFilter} <X size={12} />
                </button>
              )}
              <div className="seg">
                {[
                  ["due", "按截止"],
                  ["priority", "按优先级"],
                  ["created", "按创建"],
                  ["manual", "手动"],
                ].map(([k, label]) => (
                  <button key={k} className={sort === k ? "on" : ""} onClick={() => setSort(k)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {view !== "trash" && view !== "completed" && (
              <div className="quick-add">
                <input
                  className="input grow"
                  placeholder="添加任务，支持「明天 !高 #标签」，回车保存"
                  value={quick}
                  onChange={(e) => setQuick(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addQuick();
                    }
                  }}
                />
                <button className="btn primary" onClick={addQuick} disabled={!quick.trim()}>
                  添加
                </button>
              </div>
            )}

            <div className="tasks-list">
              {tasks.length === 0 ? (
                <Empty title={view === "trash" ? "回收站是空的" : "这里没有任务"} hint={view !== "trash" ? "在上方输入框添加第一条任务" : undefined} />
              ) : (
                tasks.map((t) => {
                  const dd = t.due_date ? dueText(t.due_date) : null;
                  const list = lists.find((l) => l.id === t.list_id);
                  const doneSub = t.subtasks?.filter((s) => s.done).length ?? 0;
                  return (
                    <div
                      key={t.id}
                      className={cn(
                        "task-row",
                        t.status === "done" && "done",
                        dragId === t.id && "dragging",
                        overId === t.id && "drag-over"
                      )}
                      draggable={sort === "manual" && view !== "trash"}
                      onDragStart={(e) => {
                        setDragId(t.id);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", t.id);
                      }}
                      onDragOver={(e) => {
                        if (!dragId || dragId === t.id) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (overId !== t.id) setOverId(t.id);
                      }}
                      onDragLeave={() => {
                        if (overId === t.id) setOverId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        dropTask(t);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOverId(null);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCtx({ x: e.clientX, y: e.clientY, taskId: t.id, taskName: t.title });
                      }}
                    >
                      {sort === "manual" && view !== "trash" && (
                        <span className="drag-handle" title="拖拽调整顺序">
                          <GripVertical size={14} />
                        </span>
                      )}
                      <button className="check" onClick={() => requestToggle(t)} aria-label="完成">
                        {t.status === "done" && <Check size={11} strokeWidth={3.2} />}
                      </button>
                      <div className="grow" onClick={() => view !== "trash" && setDetail(t)}>
                        <div className="task-title">{t.title}</div>
                        <div className="task-meta">
                          {t.priority > 0 && (
                            <span className={cn("badge", t.priority === 3 ? "p0" : t.priority === 2 ? "warn" : "accent")}>
                              {priorityLabel(t.priority)}优先级
                            </span>
                          )}
                          {dd && <span className={cn("due", dd.cls)}>{dd.text}</span>}
                          {t.due_time && <span className="due">{t.due_time}</span>}
                          {list && <span className="due">· {list.name}</span>}
                          {t.subtasks?.length > 0 && (
                            <span className="sub-count">
                              子任务 {doneSub}/{t.subtasks.length}
                            </span>
                          )}
                          {t.repeat_rule && (
                            <span className="sub-count row" style={{ gap: 3 }}>
                              <Repeat size={11} /> {t.repeat_rule === "daily" ? "每天" : t.repeat_rule === "weekdays" ? "工作日" : t.repeat_rule === "weekly" ? "每周" : t.repeat_rule === "monthly" ? "每月" : t.repeat_rule === "yearly" ? "每年" : "自定义"}
                            </span>
                          )}
                          {t.ref_type === "subscription" && <span className="badge accent">订阅续费</span>}
                          {t.tags?.map((tag) => (
                            <span key={tag} className={tagClass(tag)}>
                              {tag}
                            </span>
                          ))}
                        </div>
                      </div>
                      {view === "trash" ? (
                        <div className="row" style={{ gap: 4 }}>
                          <button
                            className="btn sm"
                            onClick={async () => {
                              await api.taskRestore(t.id);
                              bump("tasks");
                            }}
                          >
                            <RotateCcw size={12} /> 恢复
                          </button>
                          <button
                            className="btn sm danger"
                            onClick={() => setConfirm({ type: "purge", id: t.id, name: t.title })}
                          >
                            彻底删除
                          </button>
                        </div>
                      ) : (
                        <button
                          className="icon-btn danger"
                          title="删除"
                          onClick={() => setConfirm({ type: "task", id: t.id, name: t.title })}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {detail && (
        <TaskDetail
          task={detail}
          onClose={() => setDetail(null)}
          onSaved={() => {
            setDetail(null);
            bump("tasks");
            refreshMeta();
          }}
        />
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            {
              label: ctx.listName ? `在「${ctx.listName}」新建任务` : "新建任务",
              icon: <Plus size={13} />,
              onClick: () => openNewTask(ctx.listId),
            },
            {
              label: "新建清单",
              icon: <ChevronRight size={13} />,
              onClick: () => setListModal({ mode: "create", name: "" }),
            },
            ...(ctx.taskId
              ? [
                  {
                    label: view === "trash" ? "彻底删除任务" : "删除任务",
                    icon: <Trash2 size={13} />,
                    danger: true,
                    onClick: () =>
                      setConfirm({
                        type: view === "trash" ? "purge" : "task",
                        id: ctx.taskId as string,
                        name: ctx.taskName ?? "",
                      }),
                  },
                ]
              : []),
          ]}
        />
      )}

      {listModal && (
        <Modal
          title={listModal.mode === "create" ? "新建清单" : "清单设置"}
          onClose={() => setListModal(null)}
          footer={
            <>
              {listModal.mode === "rename" && (
                <button
                  className="btn danger"
                  onClick={async () => {
                    if (!listModal.id) return;
                    await api.listDelete(listModal.id);
                    setListModal(null);
                    setView("today");
                    refreshMeta();
                    bump("tasks");
                  }}
                >
                  删除清单
                </button>
              )}
              <div className="grow" />
              <button className="btn" onClick={() => setListModal(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!listModal.name.trim()}
                onClick={async () => {
                  try {
                    if (listModal.mode === "create") await api.listCreate(listModal.name.trim());
                    else if (listModal.id) await api.listRename(listModal.id, listModal.name.trim());
                    setListModal(null);
                    refreshMeta();
                    bump("tasks");
                  } catch (e) {
                    toast(String(e), "error");
                  }
                }}
              >
                保存
              </button>
            </>
          }
        >
          <div className="field">
            <label>清单名称</label>
            <input
              className="input"
              autoFocus
              value={listModal.name}
              onChange={(e) => setListModal({ ...listModal, name: e.target.value })}
            />
          </div>
          {listModal.mode === "rename" && (
            <p className="tiny muted" style={{ margin: 0 }}>
              删除清单不会删除其中的任务，任务会回到「无清单」状态。
            </p>
          )}
        </Modal>
      )}

      {create && (
        <TaskDetail
          initial={{
            list_id: create.listId ?? null,
            due_date: view === "today" ? todayStr() : null,
          }}
          onClose={() => setCreate(null)}
          onSaved={() => {
            setCreate(null);
            if (view === "trash" || view === "completed") {
              setView("today");
              setListId(null);
            }
            bump("tasks");
            refreshMeta();
          }}
        />
      )}

      {confirm && (
        <Confirm
          title={confirm.type === "purge" ? "彻底删除任务" : "删除任务"}
          message={
            confirm.type === "purge"
              ? `「${confirm.name}」将被永久删除，无法恢复。`
              : `「${confirm.name}」将移入回收站，保留 30 天。`
          }
          confirmText={confirm.type === "purge" ? "彻底删除" : "删除"}
          danger
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              if (confirm.type === "purge") await api.taskPurge(confirm.id);
              else await api.taskDelete(confirm.id);
              bump("tasks");
              refreshMeta();
            } catch (e) {
              toast(String(e), "error");
            }
          }}
        />
      )}
      {askComplete && (
        <Modal
          title="完成父任务"
          sub={askComplete.title}
          onClose={() => setAskComplete(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAskComplete(null)}>
                取消
              </button>
              <button className="btn" onClick={() => doToggle(askComplete, false)}>
                仅完成父任务
              </button>
              <button className="btn primary" onClick={() => doToggle(askComplete, true)}>
                连同子任务一并完成
              </button>
            </>
          }
        >
          <p style={{ margin: 0, fontSize: 13, color: "var(--ink-2)" }}>
            该任务还有 {(askComplete.subtasks ?? []).filter((s) => !s.done).length} 个子任务未完成，请选择处理方式。
          </p>
        </Modal>
      )}

      {undo && (
        <div className="undo-bar">
          <span>已完成「{undo.title}」</span>
          <button
            className="btn sm"
            onClick={async () => {
              if (undoTimer.current) window.clearTimeout(undoTimer.current);
              await api.taskToggle(undo.id, false);
              setUndo(null);
              bump("tasks");
              toast("已撤销完成", "info");
            }}
          >
            撤销
          </button>
        </div>
      )}
    </div>
  );
}

function TaskDetail({
  task,
  initial,
  onClose,
  onSaved,
}: {
  task?: Task;
  initial?: Partial<Task>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const lists = useApp((s) => s.lists);
  const tags = useApp((s) => s.tags);
  const toast = useApp((s) => s.toast);
  const isNew = !task;
  const [draft, setDraft] = useState<Task>(() =>
    task
      ? { ...task, subtasks: task.subtasks ?? [] }
      : ({
          id: "",
          title: "",
          notes: "",
          status: "todo",
          subtasks: [],
          tags: [],
          priority: 0,
          remind_offset: 0,
          repeat_rule: null,
          due_date: null,
          due_time: null,
          list_id: null,
          sort_order: 0,
          created_at: "",
          updated_at: "",
          ...initial,
        } as Task),
  );
  const [newSub, setNewSub] = useState("");
  const [saving, setSaving] = useState(false);
  const [customDays, setCustomDays] = useState(() => {
    const m = /^days:(\d+)$/.exec(task?.repeat_rule ?? "");
    return m ? Number(m[1]) : 2;
  });

  const set = (patch: Partial<Task>) => setDraft((d) => ({ ...d, ...patch }));

  const repeatValue = draft.repeat_rule ?? "";
  const repeatSelect = repeatValue.startsWith("days:") ? "custom" : repeatValue;
  const remindOptions = [...REMIND_OPTIONS];
  if (draft.remind_offset && !remindOptions.some((o) => o.v === draft.remind_offset)) {
    remindOptions.push({ v: draft.remind_offset, label: `提前 ${draft.remind_offset} 分钟` });
  }

  const addSub = () => {
    const title = newSub.trim();
    if (!title) return;
    if (draft.subtasks.length >= 50) {
      toast("子任务最多 50 个", "error");
      return;
    }
    const sub: Subtask = { id: uid(), title, done: false };
    set({ subtasks: [...draft.subtasks, sub] });
    setNewSub("");
  };

  const save = async () => {
    if (!draft.title.trim()) {
      toast("标题不能为空", "error");
      return;
    }
    setSaving(true);
    const payload = {
      title: draft.title.trim(),
      notes: draft.notes,
      list_id: draft.list_id,
      priority: draft.priority,
      due_date: draft.due_date || null,
      due_time: draft.due_time || null,
      remind_offset: draft.remind_offset,
      repeat_rule: draft.repeat_rule || null,
      subtasks: draft.subtasks,
      tags: draft.tags ?? [],
    };
    try {
      if (isNew) await api.taskCreate(payload);
      else await api.taskUpdate(draft.id, payload);
      onSaved();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={isNew ? "新建任务" : "任务详情"}
      sub={task?.ref_type === "subscription" ? "该任务由订阅自动生成" : undefined}
      onClose={onClose}
      drawer
      footer={
        <>
          {!isNew && (
            <button
              className="btn danger"
              onClick={async () => {
                await api.taskDelete(draft.id);
                onSaved();
              }}
            >
              <Trash2 size={14} /> 删除
            </button>
          )}
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? (isNew ? "创建中…" : "保存中…") : isNew ? "创建任务" : "保存"}
          </button>
        </>
      }
    >
      <div className="field">
        <label>标题</label>
        <input
          className="input"
          autoFocus={isNew}
          maxLength={200}
          placeholder={isNew ? "要做什么？" : undefined}
          value={draft.title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </div>

      <div className="row" style={{ alignItems: "flex-start", gap: 14 }}>
        <div className="field grow">
          <label>清单</label>
          <Select
            value={draft.list_id ?? ""}
            options={[{ value: "", label: "无清单" }, ...lists.map((l) => ({ value: l.id, label: l.name }))]}
            onChange={(v) => set({ list_id: v || null })}
            ariaLabel="清单"
          />
        </div>
        <div className="field grow">
          <label>优先级</label>
          <div className="seg" style={{ width: "100%" }}>
            {[0, 1, 2, 3].map((p) => (
              <button
                key={p}
                className={draft.priority === p ? "on" : ""}
                style={{ flex: 1 }}
                onClick={() => set({ priority: p })}
              >
                {p === 0 ? "无" : priorityLabel(p)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="row" style={{ alignItems: "flex-start", gap: 14 }}>
        <div className="field grow">
          <label>截止日期</label>
          <DatePicker
            value={draft.due_date ?? ""}
            onChange={(v) => set({ due_date: v || null })}
            placeholder="选择日期"
          />
        </div>
        <div className="field grow">
          <label>时间（可选）</label>
          <TimePicker
            value={draft.due_time ?? ""}
            onChange={(v) => set({ due_time: v || null })}
            placeholder="选择时间"
          />
        </div>
      </div>

      <div className="row" style={{ alignItems: "flex-start", gap: 14 }}>
        <div className="field grow">
          <label>提醒</label>
          <Select
            value={String(draft.remind_offset)}
            options={remindOptions.map((o) => ({ value: String(o.v), label: o.label }))}
            onChange={(v) => set({ remind_offset: Number(v) })}
            ariaLabel="提醒"
          />
        </div>
        <div className="field grow">
          <label>重复</label>
          <Select
            value={repeatSelect}
            options={REPEAT_OPTIONS.map((o) => ({ value: o.v, label: o.label }))}
            onChange={(v) => {
              if (v === "custom") set({ repeat_rule: `days:${customDays}` });
              else set({ repeat_rule: v || null });
            }}
            ariaLabel="重复"
          />
          {repeatValue.startsWith("days:") && (
            <div className="row" style={{ gap: 6, marginTop: 6 }}>
              <span className="tiny muted">每</span>
              <input
                type="number"
                className="input"
                style={{ width: 80, height: 30 }}
                min={1}
                max={3650}
                value={customDays}
                onChange={(e) => {
                  const d = Math.min(3650, Math.max(1, Number(e.target.value) || 1));
                  setCustomDays(d);
                  set({ repeat_rule: `days:${d}` });
                }}
              />
              <span className="tiny muted">天</span>
            </div>
          )}
        </div>
      </div>

      <div className="field">
        <label>备注</label>
        <textarea
          className="textarea"
          maxLength={5000}
          value={draft.notes}
          onChange={(e) => set({ notes: e.target.value })}
          placeholder="补充说明、链接…"
        />
      </div>

      <div className="field">
        <label>子任务</label>
        {draft.subtasks.map((s, i) => (
          <div key={s.id} className="row" style={{ gap: 8, marginBottom: 6 }}>
            <Checkbox
              checked={s.done}
              onChange={(v) => {
                const next = [...draft.subtasks];
                next[i] = { ...s, done: v };
                set({ subtasks: next });
              }}
            />
            <input
              className="input"
              style={{ height: 30 }}
              maxLength={200}
              value={s.title}
              onChange={(e) => {
                const next = [...draft.subtasks];
                next[i] = { ...s, title: e.target.value };
                set({ subtasks: next });
              }}
            />
            <button
              className="icon-btn danger"
              onClick={() => set({ subtasks: draft.subtasks.filter((x) => x.id !== s.id) })}
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <div className="row" style={{ gap: 8 }}>
          <input
            className="input"
            style={{ height: 32 }}
            placeholder={draft.subtasks.length >= 50 ? "已达到 50 个子任务上限" : "添加子任务，回车确认"}
            maxLength={200}
            disabled={draft.subtasks.length >= 50}
            value={newSub}
            onChange={(e) => setNewSub(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addSub();
              }
            }}
          />
          <button className="btn sm" onClick={addSub} disabled={draft.subtasks.length >= 50}>
            <Plus size={13} /> 添加
          </button>
        </div>
      </div>

      <div className="field">
        <label>标签</label>
        <TagPicker tags={draft.tags ?? []} suggestions={tags} onChange={(t) => set({ tags: t.slice(0, 10) })} />
      </div>

      {!isNew && (
        <div className="tiny muted">
          创建于 {fmtDateTime(draft.created_at)} · 子任务 {draft.subtasks.filter((s) => s.done).length}/
          {draft.subtasks.length}
        </div>
      )}
    </Modal>
  );
}
