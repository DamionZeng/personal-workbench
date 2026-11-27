/** 正在执行任务的会话集合，供左侧列表显示 loading 状态 */
type Listener = () => void;

const counts = new Map<string, number>();
let snapshot: ReadonlySet<string> = new Set();
const listeners = new Set<Listener>();

function sync() {
  snapshot = new Set(counts.keys());
  listeners.forEach((fn) => fn());
}

export const runningSessions = {
  begin(id: string) {
    if (!id) return;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    sync();
  },
  end(id: string) {
    if (!id) return;
    const n = counts.get(id);
    if (n === undefined) return;
    if (n <= 1) counts.delete(id);
    else counts.set(id, n - 1);
    sync();
  },
  get(): ReadonlySet<string> {
    return snapshot;
  },
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};
