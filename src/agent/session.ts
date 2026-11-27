import { api } from "../api";
import type { StoredMessage } from "./types";

export const agentSessionStore = {
  list: () => api.agentSessions(),
  create: (title?: string) => api.agentSessionCreate(title),
  rename: (id: string, title: string) => api.agentSessionRename(id, title),
  remove: (id: string) => api.agentSessionDelete(id),
  clear: (id: string) => api.agentSessionClear(id),
  load: async (id: string): Promise<StoredMessage[]> => {
    const rows = await api.agentMessages(id);
    return (rows ?? []).filter((m) => m && typeof m === "object") as StoredMessage[];
  },
  append: (sessionId: string, message: StoredMessage) =>
    api.agentMessageAppend(sessionId, message),
};
