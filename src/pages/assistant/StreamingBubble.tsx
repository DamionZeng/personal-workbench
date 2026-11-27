import { useSyncExternalStore } from "react";
import { streamStore } from "../../agent/stream";

/** 流式文本单独订阅流缓冲，父组件不随 token 重渲染 */
export function StreamingBubble() {
  const text = useSyncExternalStore(streamStore.subscribe, streamStore.get);
  if (!text) return null;
  return (
    <div className="agent-msg assistant">
      <div className="chat-bubble assistant">{text}</div>
    </div>
  );
}
