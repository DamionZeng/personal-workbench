export type View =
  | "dashboard"
  | "tasks"
  | "notes"
  | "chat"
  | "plugins"
  | "vault"
  | "expiry"
  | "clipboard"
  | "reminders"
  | "resources"
  | "settings";

export interface AgentSessionRow {
  id: string;
  title: string;
  updated_at: string;
  message_count: number;
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerRow {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: number;
  auto_approve: number;
  tools: McpToolInfo[];
  status: "stopped" | "connecting" | "ready" | "error";
  error?: string | null;
  description?: string;
  icon?: string;
  created_at: string;
  updated_at: string;
}

export interface SkillRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  body: string;
  source: string;
  source_url: string;
  market_id: string;
  version: string;
  enabled: number;
  file_count: number;
  icon?: string;
  created_at: string;
  updated_at: string;
  files?: string[];
}

export interface ResourceFile {
  id: string;
  name: string;
  path: string;
  ext: string;
  size: number;
  notes: string;
  last_opened_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  exists: boolean;
  tags: string[];
}

export type SheetColumnType = "text" | "number" | "date" | "check" | "link";

export interface SheetColumn {
  key: string;
  name: string;
  type: SheetColumnType;
}

export interface SheetTable {
  id: string;
  title: string;
  columns: SheetColumn[];
  row_count: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  tags: string[];
}

export interface SheetRow {
  id: string;
  table_id: string;
  cells: Record<string, string>;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SheetPayload {
  table: SheetTable;
  rows: SheetRow[];
}

export interface SheetSearchResult extends SheetTable {
  match?: { column: string; value: string } | null;
}

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  count: number;
  cooldown: number;
  failed: number;
}

export interface Tag {
  id: string;
  name: string;
  color: number;
  count: number;
  task_count: number;
}

export interface TaskList {
  id: string;
  name: string;
  sort_order: number;
  count: number;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface Task {
  id: string;
  title: string;
  notes: string;
  list_id: string | null;
  priority: number;
  due_date: string | null;
  due_time: string | null;
  remind_offset: number;
  repeat_rule: string | null;
  status: string;
  subtasks: Subtask[];
  sort_order: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  deleted_at: string | null;
  archived: number;
  ref_type: string | null;
  ref_id: string | null;
  tags: string[];
}

export interface Note {
  id: string;
  title: string;
  body: string;
  summary: string;
  pinned: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  tags: string[];
}

export interface VaultField {
  key: string;
  label: string;
  kind: string;
  value: string;
  options?: string[];
  optionLabels?: Record<string, string>;
  secret?: boolean;
}

export interface VaultItem {
  id: string;
  type: string;
  title: string;
  fields: VaultField[];
  notes: string;
  expires_on: string | null;
  tags: string[];
  updated_at: string;
  created_at: string;
}

export interface ExpiryItem {
  id: string;
  title: string;
  date: string;
  category: string;
  notes: string;
  archived: number;
  kind: "open" | "vault";
  days: number;
  group: string;
  tags: string[];
}

export interface ExpiryPayload {
  open: ExpiryItem[];
  secure: ExpiryItem[];
  secure_groups: { days: number; count: number; group: string }[];
  vault_locked: boolean;
  vault_count: number;
}

export interface ClipboardItem {
  id: string;
  content: string;
  truncated: number;
  pinned: number;
  created_at: string;
}

export interface Reminder {
  id: string;
  record_type: string;
  record_id: string;
  title: string;
  generic: boolean;
  due_at: string;
  read: boolean;
  fired: boolean;
}

export interface SearchResults {
  tasks: any[];
  notes: any[];
  vault: any[];
  expiry: any[];
  clipboard: any[];
  tags: { id: string; name: string }[];
  sheets: { id: string; title: string; snippet: string | null; row_count: number }[];
  files: { id: string; name: string; snippet: string | null; path: string; ext: string }[];
  vault_locked: boolean;
  vault_count: number;
}

export interface DashboardData {
  today_tasks: {
    id: string;
    title: string;
    due_date: string;
    due_time: string | null;
    priority: number;
    status: string;
    sort_order: number;
    overdue: boolean;
  }[];
  overdue_count: number;
  upcoming: {
    id: string;
    kind: string;
    title: string;
    date: string;
    category: string;
    days: number;
  }[];
  vault_upcoming_count: number;
  recent_notes: { id: string; title: string; updated_at: string }[];
  weekly: { date: string; done: number; created: number }[];
  stats: {
    tasks_open: number;
    tasks_done: number;
    notes: number;
    sheets: number;
    files: number;
    vault: number;
    expiry: number;
    tags: number;
    clipboard: number;
  };
  vault: {
    initialized: boolean;
    unlocked: boolean;
    count: number;
    recent: { id: string; title: string; type: string }[];
  };
}
