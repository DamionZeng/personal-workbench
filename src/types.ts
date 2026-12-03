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
  /** MCP 服务声明的只读提示（部分服务会返回） */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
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

export interface SearchHit {
  id: string;
  title: string;
  snippet?: string | null;
  score?: number;
  updated_at?: string;
  tags?: string[];
  type?: string;
  date?: string;
  created_at?: string;
  real_title?: string | null;
}

export interface SearchResults {
  tasks: SearchHit[];
  notes: SearchHit[];
  vault: SearchHit[];
  expiry: SearchHit[];
  clipboard: SearchHit[];
  tags: { id: string; name: string }[];
  sheets: { id: string; title: string; snippet: string | null; row_count: number }[];
  files: { id: string; name: string; snippet: string | null; path: string; ext: string }[];
  vault_locked: boolean;
  vault_count: number;
}

/** 备忘的双链信息 */
export interface NoteLinkOut {
  title: string;
  id: string | null;
  exists: boolean;
}

export interface NoteBacklink {
  id: string;
  title: string;
}

export interface NoteLinks {
  outgoing: NoteLinkOut[];
  backlinks: NoteBacklink[];
}

/** 回收站条目 */
export interface TrashEntry {
  id: string;
  title: string;
  type: string;
  type_label: string;
  deleted_at: string;
}

export interface VaultRecentItem {
  id: string;
  title: string;
  type: string;
  updated_at: string;
}

/** 备份校验摘要 */
export interface BackupSummary {
  ok: boolean;
  skills: number;
  vault_items: number;
  tasks: number;
  notes: number;
  expiry_items: number;
}

export interface BackupImportResult {
  ok?: boolean;
}

/** 新建 / 更新 MCP 服务的提交结构 */
export interface McpServerConfig {
  id?: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
  auto_approve: boolean;
  description: string;
  logoUrl: string;
}

export interface McpConnectResult {
  status: string;
  tools: McpToolInfo[];
  error?: string | null;
}

export interface ProcessInfo {
  Id?: number;
  ProcessName?: string;
  MainWindowTitle?: string;
}

export interface SkillInstallResult {
  id?: string;
  slug?: string;
  name: string;
}

export interface QuickCapturePayload {
  kind: string;
  title: string;
  body: string;
  priority: number;
  due_date: string | null;
  due_time: string | null;
  tags: string[];
}

/* ---------- 插件市场 ---------- */

export interface MarketRepository {
  url?: string;
}

export interface MarketRuntimeArg {
  value?: string;
}

export interface MarketEnvVar {
  name?: string;
  default?: string;
}

export interface MarketPackage {
  registryType?: string;
  runtimeHint?: string;
  identifier?: string;
  runtimeArguments?: MarketRuntimeArg[];
  environmentVariables?: MarketEnvVar[];
}

export interface MarketRemote {
  url?: string;
  type?: string;
}

export interface MarketServerConfigEntry {
  command?: string;
  args?: string[];
  url?: string;
}

export interface MarketServerConfig {
  transport?: string;
  mcpServers?: Record<string, MarketServerConfigEntry>;
  parameters?: Record<string, { name?: string; in?: string }>;
}

export interface MarketMcpItem {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  logoUrl?: string;
  version?: string;
  source?: string;
  sourceUrl?: string;
  downloads?: number;
  views?: number;
  author?: string;
  categories?: string[];
  repository?: MarketRepository;
  readme?: string;
  serverConfig?: MarketServerConfig[];
  packages?: MarketPackage[];
  remotes?: MarketRemote[];
}

export interface MarketSkillItem {
  id?: string;
  marketId?: string;
  slug?: string;
  name?: string;
  description?: string;
  logoUrl?: string;
  author?: string;
  category?: string;
  installs?: number;
  sourceUrl?: string;
  source?: string;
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
