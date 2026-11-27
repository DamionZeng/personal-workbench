/** 流式输出缓冲：放在组件树之外，只有订阅它的叶子组件会刷新 */
type Listener = () => void;

let text = "";
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((fn) => fn());
}

export const streamStore = {
  get(): string {
    return text;
  },
  append(chunk: string) {
    if (!chunk) return;
    text += chunk;
    emit();
  },
  reset() {
    if (!text) return;
    text = "";
    emit();
  },
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};
