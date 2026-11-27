import { useCallback, useState, type MouseEvent } from "react";
import { api } from "./api";

/**
 * 右键菜单接线：统一记录坐标与上下文数据，并阻止浏览器默认菜单。
 * 用法：const { ctx, open, close } = useContextMenu<{ id?: string }>();
 */
export function useContextMenu<T = Record<string, never>>() {
  const [ctx, setCtx] = useState<({ x: number; y: number } & T) | null>(null);

  const open = (e: MouseEvent, data?: T) => {
    e.preventDefault();
    setCtx({ x: e.clientX, y: e.clientY, ...(data ?? ({} as T)) } as { x: number; y: number } & T);
  };
  const close = useCallback(() => setCtx(null), []);

  return { ctx, open, close };
}

type Sortable = { id: string; sort_order?: number | null };

/**
 * 任务拖拽重排：维护拖拽/悬停状态，按「相邻取中值」写回排序。
 * 相邻排序值过近时降级为整体重排，Dashboard 与 Tasks 共用同一套算法。
 */
export function useTaskReorder<T extends Sortable>(opts: {
  /** 成功写回排序后回调（通常用于刷新版本号） */
  onDone?: () => void;
  /** 失败回调（通常用于提示并重新加载） */
  onError?: (e: unknown) => void;
} = {}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const reset = useCallback(() => {
    setDragId(null);
    setOverId(null);
  }, []);

  /**
   * 拖拽结束时调用：把 sourceId 移到 targetId 所在位置并持久化。
   * apply 用于把重排后的数组乐观写回页面状态。
   */
  const drop = async (items: T[], targetId: string, apply: (next: T[]) => void) => {
    const sourceId = dragId;
    reset();
    if (!sourceId || sourceId === targetId) return;
    const from = items.findIndex((t) => t.id === sourceId);
    const to = items.findIndex((t) => t.id === targetId);
    if (from < 0 || to < 0) return;

    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    apply(next);

    const prev = next[to - 1];
    const after = next[to + 1];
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
        // 相邻任务的排序值相同，无法取中值，按当前顺序整体重排
        await Promise.all(next.map((t, i) => api.taskReorder(t.id, i + 1)));
      } else {
        await api.taskReorder(moved.id, order);
      }
      opts.onDone?.();
    } catch (e) {
      opts.onError?.(e);
    }
  };

  return { dragId, overId, setDragId, setOverId, reset, drop };
}
