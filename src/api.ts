import { invoke } from "@tauri-apps/api/core";
import type {
  AgentSessionRow,
  BackupImportResult,
  BackupSummary,
  ClipboardItem,
  DashboardData,
  ExpiryItem,
  ExpiryPayload,
  McpConnectResult,
  McpServerConfig,
  McpServerRow,
  McpToolInfo,
  Note,
  NoteLinks,
  ProcessInfo,
  QuickCapturePayload,
  Reminder,
  ResourceFile,
  SearchResults,
  SheetPayload,
  SheetRow,
  SheetTable,
  SheetSearchResult,
  SheetColumn,
  SkillInstallResult,
  SkillRow,
  Tag,
  Task,
  TaskList,
  TrashEntry,
  VaultItem,
  VaultRecentItem,
  VaultStatus,
  MarketMcpItem,
  MarketSkillItem,
} from "./types";
import type { StoredMessage } from "./agent/types";

export const api = {
  // vault
  vaultStatus: () => invoke<VaultStatus>("vault_status"),
  vaultInit: (password: string) => invoke<VaultStatus>("vault_init", { password }),
  vaultUnlock: (password: string) => invoke<VaultStatus>("vault_unlock", { password }),
  vaultLock: () => invoke<VaultStatus>("vault_lock"),
  vaultChangePassword: (oldPassword: string, newPassword: string) =>
    invoke("vault_change_password", { oldPassword, newPassword }),
  vaultList: () => invoke<VaultItem[]>("vault_list"),
  vaultGet: (id: string) => invoke<VaultItem>("vault_get", { id }),
  vaultSave: (item: Partial<VaultItem>) => invoke<VaultItem>("vault_save", { item }),
  vaultDelete: (id: string) => invoke("vault_delete", { id }),
  vaultRestore: (id: string) => invoke("vault_restore", { id }),
  vaultPurge: (id: string) => invoke("vault_purge", { id }),
  vaultRecent: (limit: number) => invoke<VaultRecentItem[]>("vault_recent", { limit }),

  // tasks
  taskList: (filter: Record<string, unknown>) => invoke<Task[]>("task_list", { filter }),
  taskGet: (id: string) => invoke<Task>("task_get", { id }),
  taskCreate: (payload: Partial<Task>) => invoke<Task>("task_create", { payload }),
  taskUpdate: (id: string, payload: Partial<Task>) =>
    invoke<Task>("task_update", { id, payload }),
  taskToggle: (id: string, done: boolean) =>
    invoke<{ ok: boolean; next_id: string | null }>("task_toggle", { id, done }),
  taskDelete: (id: string) => invoke("task_delete", { id }),
  taskRestore: (id: string) => invoke("task_restore", { id }),
  taskPurge: (id: string) => invoke("task_purge", { id }),
  taskReorder: (id: string, sortOrder: number) =>
    invoke("task_reorder", { id, sortOrder }),

  lists: () => invoke<TaskList[]>("lists_list"),
  listCreate: (name: string) => invoke<TaskList>("list_create", { name }),
  listRename: (id: string, name: string) => invoke("list_rename", { id, name }),
  listDelete: (id: string) => invoke("list_delete", { id }),

  trashList: () => invoke<TrashEntry[]>("trash_list"),
  trashRestore: (id: string, recordType: string) =>
    invoke("trash_restore", { id, recordType }),
  trashPurge: (id: string, recordType: string) =>
    invoke("trash_purge", { id, recordType }),

  // notes
  noteList: (filter: Record<string, unknown>) => invoke<Note[]>("note_list", { filter }),
  noteGet: (id: string) => invoke<Note>("note_get", { id }),
  noteCreate: (body?: string) => invoke<Note>("note_create", { body: body ?? "" }),
  noteUpdate: (id: string, body: string, tags?: string[]) =>
    invoke<Note>("note_update", { id, body, tags }),
  notePin: (id: string, pinned: boolean) => invoke("note_set_pinned", { id, pinned }),
  noteDelete: (id: string) => invoke("note_delete", { id }),
  noteRestore: (id: string) => invoke("note_restore", { id }),
  noteLinks: (id: string) => invoke<NoteLinks>("note_links", { id }),
  noteTitles: () => invoke<{ id: string; title: string }[]>("note_titles"),
  noteSaveImage: (data: string, ext: string) =>
    invoke<{ name: string; size: number }>("note_save_image", { data, ext }),

  // tags
  tags: () => invoke<Tag[]>("tag_list"),
  tagRename: (id: string, name: string) => invoke("tag_rename", { id, name }),
  tagColor: (id: string, color: number) => invoke("tag_set_color", { id, color }),
  tagDelete: (id: string) => invoke("tag_delete", { id }),

  // expiry
  expiryList: () => invoke<ExpiryPayload>("expiry_list"),
  expiryCreate: (payload: Partial<ExpiryItem>) => invoke("expiry_create", { payload }),
  expiryUpdate: (id: string, payload: Partial<ExpiryItem>) =>
    invoke("expiry_update", { id, payload }),
  expiryDelete: (id: string) => invoke("expiry_delete", { id }),
  expiryRestore: (id: string) => invoke("expiry_restore", { id }),
  expiryArchive: (id: string, kind: string) => invoke("expiry_archive", { id, kind }),
  expiryToTask: (id: string, kind: string) => invoke("expiry_to_task", { id, kind }),
  subscriptionList: () =>
    invoke<{ locked: boolean; items: VaultItem[] }>("subscription_list"),
  subscriptionAction: (id: string, action: string) =>
    invoke("subscription_action", { id, action }),

  // reminders
  reminders: (filter: Record<string, unknown>) =>
    invoke<Reminder[]>("reminder_list", { filter }),
  reminderRead: (id: string) => invoke("reminder_mark_read", { id }),
  reminderReadAll: () => invoke("reminder_mark_all_read"),
  reminderUnread: () => invoke<number>("reminder_unread_count"),
  reminderDelete: (id: string) => invoke("reminder_delete", { id }),

  // clipboard
  clipboardStatus: () =>
    invoke<{
      enabled: boolean;
      paused_until: string;
      paused: boolean;
      notice_seen: boolean;
      count: number;
      clear_secs: number;
    }>("clipboard_status"),
  clipboardNoteSeen: () => invoke("clipboard_note_seen"),
  clipboardList: (q?: string) => invoke<ClipboardItem[]>("clipboard_list", { q: q ?? null }),
  clipboardCopy: (id: string) => invoke("clipboard_copy", { id }),
  clipboardCopyText: (text: string, sensitive: boolean) =>
    invoke("clipboard_copy_text", { text, sensitive }),
  clipboardPin: (id: string, pinned: boolean) => invoke("clipboard_pin", { id, pinned }),
  clipboardDelete: (id: string) => invoke("clipboard_delete", { id }),
  clipboardClear: () => invoke("clipboard_clear"),
  clipboardPause: (minutes: number) => invoke("clipboard_pause", { minutes }),
  clipboardResume: () => invoke("clipboard_resume"),
  clipboardSetEnabled: (enabled: boolean, clear: boolean) =>
    invoke("clipboard_set_enabled", { enabled, clear }),

  // resources · files
  fileList: (q?: string) => invoke<ResourceFile[]>("file_list", { q: q ?? null }),
  fileAdd: (items: { path: string; name?: string }[]) =>
    invoke<ResourceFile[]>("file_add", { items }),
  fileUpdate: (id: string, payload: Partial<ResourceFile>) =>
    invoke<ResourceFile>("file_update", { id, payload }),
  fileDelete: (id: string) => invoke("file_delete", { id }),
  fileRestore: (id: string) => invoke("file_restore", { id }),
  filePurge: (id: string) => invoke("file_purge", { id }),
  fileOpen: (id: string) => invoke("file_open", { id }),
  fileReveal: (id: string) => invoke("file_reveal", { id }),
  readFileBase64: (path: string) => invoke<string>("file_read_base64", { path }),

  // resources · sheets
  sheetList: () => invoke<SheetTable[]>("sheet_list"),
  sheetGet: (id: string) => invoke<SheetPayload>("sheet_get", { id }),
  sheetCreate: (title: string) => invoke<SheetTable>("sheet_create", { title }),
  sheetUpdate: (id: string, payload: Partial<SheetTable>) =>
    invoke<SheetTable>("sheet_update", { id, payload }),
  sheetDelete: (id: string) => invoke("sheet_delete", { id }),
  sheetRestore: (id: string) => invoke("sheet_restore", { id }),
  sheetPurge: (id: string) => invoke("sheet_purge", { id }),
  sheetRowAdd: (tableId: string) => invoke<SheetRow>("sheet_row_add", { tableId }),
  sheetRowUpdate: (id: string, cells: Record<string, string>) =>
    invoke<SheetRow>("sheet_row_update", { id, cells }),
  sheetRowDelete: (id: string) => invoke("sheet_row_delete", { id }),
  sheetSearch: (q: string) => invoke<SheetSearchResult[]>("sheet_search", { q }),
  sheetReplace: (
    id: string,
    columns: SheetColumn[],
    rows: Record<string, string>[],
  ) => invoke<SheetTable>("sheet_replace", { id, columns, rows }),
  sheetImport: (
    title: string,
    columns: SheetColumn[],
    rows: Record<string, string>[],
  ) => invoke<SheetTable>("sheet_import", { title, columns, rows }),

  // search
  search: (q: string) => invoke<SearchResults>("global_search", { q }),
  searchHistoryAdd: (query: string) => invoke("search_history_add", { query }),
  searchHistory: () => invoke<{ id: string; query: string }[]>("search_history_list"),
  searchHistoryClear: () => invoke("search_history_clear"),
  searchHistoryDelete: (id: string) => invoke("search_history_delete", { id }),

  // dashboard
  dashboard: (days?: number) => invoke<DashboardData>("dashboard", { days: days ?? 7 }),

  // settings
  settings: () =>
    invoke<{
      settings: Record<string, string>;
      vault_initialized: boolean;
      vault_unlocked: boolean;
      vault_count: number;
    }>("settings_get"),
  setSetting: (key: string, value: string) => invoke("settings_set", { key, value }),
  appInfo: () =>
    invoke<{ version: string; data_dir: string; db_path: string }>("app_info"),
  setAutostart: (enabled: boolean) => invoke("set_autostart", { enabled }),
  petShow: () => invoke("pet_show"),
  shortcutCaptureMode: (active: boolean) =>
    invoke<void>("shortcut_capture_mode", { active }),

  // quick capture
  quickSave: (payload: QuickCapturePayload) =>
    invoke<{ id: string; kind: string }>("quick_capture_save", { payload }),
  quickUndo: () => invoke("quick_capture_undo"),

  // backup
  backupExport: (path: string, password: string) =>
    invoke("backup_export", { path, password }),
  backupInspect: (path: string, password: string) =>
    invoke<BackupSummary>("backup_inspect", { path, password }),
  backupImport: (path: string, password: string, mode: string) =>
    invoke<BackupImportResult>("backup_import", { path, password, mode }),
  backupDefaultDir: () => invoke<string>("backup_dir_default"),
  openDir: (path: string) => invoke<{ ok: boolean }>("open_dir", { path }),
  setDataDir: (path: string) =>
    invoke<{ ok: boolean; restart_required?: boolean }>("set_data_dir", { path }),
  saveAvatar: (path: string) => invoke<string>("save_avatar", { path }),

  // agent sessions
  agentSessions: () => invoke<AgentSessionRow[]>("agent_session_list"),
  agentSessionCreate: (title?: string) =>
    invoke<AgentSessionRow>("agent_session_create", { title: title ?? null }),
  agentSessionRename: (id: string, title: string) =>
    invoke("agent_session_rename", { id, title }),
  agentSessionDelete: (id: string) => invoke("agent_session_delete", { id }),
  agentSessionClear: (id: string) => invoke("agent_session_clear", { id }),
  agentMessages: (sessionId: string) =>
    invoke<StoredMessage[]>("agent_message_list", { sessionId }),
  agentMessageAppend: (sessionId: string, message: StoredMessage) =>
    invoke<{ ok: boolean; id: string; title: string | null }>("agent_message_append", {
      sessionId,
      message,
    }),
  agentTurnSnapshot: () => invoke<{ id: string }>("agent_turn_snapshot"),
  agentTurnRollback: (id: string) =>
    invoke<{ ok: boolean }>("agent_turn_rollback", { id }),

  // plugins · mcp
  mcpServerList: () => invoke<McpServerRow[]>("mcp_server_list"),
  mcpSave: (config: McpServerConfig) => invoke<McpServerRow>("mcp_save", { config }),
  mcpDelete: (id: string) => invoke("mcp_delete", { id }),
  mcpSetEnabled: (id: string, enabled: boolean) =>
    invoke<McpServerRow>("mcp_set_enabled", { id, enabled }),
  mcpConnect: (id: string) => invoke<McpConnectResult>("mcp_connect", { id }),
  mcpDisconnect: (id: string) => invoke<{ status: string }>("mcp_disconnect", { id }),
  mcpTools: (id: string) =>
    invoke<{ tools: McpToolInfo[]; stale?: boolean; error?: string }>("mcp_tools", { id }),
  mcpCall: (id: string, tool: string, args: Record<string, unknown>) =>
    invoke<{ ok: boolean; text: string; raw: unknown }>("mcp_call", { id, tool, args }),

  // plugins · market
  marketMcpSearch: (query: string, cursor?: string | null, limit = 20) =>
    invoke<{
      items: MarketMcpItem[];
      nextCursor: string | null;
      total?: number | null;
      source?: string;
      warming?: boolean;
    }>("market_mcp_search", {
      query,
      cursor: cursor ?? null,
      limit,
    }),
  mcpMarketDetail: (id: string) => invoke<MarketMcpItem>("mcp_market_detail", { id }),
  marketSkillSearch: (query: string, limit = 24, offset = 0, category = "") =>
    invoke<{
      items: MarketSkillItem[];
      total: number;
      limit: number;
      offset: number;
      source?: string;
      warning?: string;
    }>("market_skill_search", {
      query,
      limit,
      offset,
      category: category || null,
    }),
  skillCategories: () =>
    invoke<{ id: string; name: string }[]>("skill_categories"),

  // plugins · skills
  skillList: () => invoke<SkillRow[]>("skill_list"),
  skillGet: (id: string, withFiles: boolean) =>
    invoke<SkillRow>("skill_get", { id, withFiles }),
  skillFileRead: (skillId: string, path: string) =>
    invoke<string>("skill_file_read", { skillId, path }),
  skillSetEnabled: (id: string, enabled: boolean) =>
    invoke("skill_set_enabled", { id, enabled }),
  skillDelete: (id: string) => invoke("skill_delete", { id }),
  skillUpdate: (id: string, name: string, description: string) =>
    invoke("skill_update", { id, name, description }),
  skillInstallGithub: (payload: {
    sourceUrl: string;
    slug: string;
    name: string;
    description: string;
    subpath?: string | null;
  }) => invoke<SkillInstallResult>("skill_install_github", payload),
  skillInstallModelscope: (payload: {
    id: string;
    slug: string;
    name: string;
    description: string;
    logoUrl?: string;
  }) => invoke<SkillInstallResult>("skill_install_modelscope", payload),
  skillMarketPreview: (id: string) =>
    invoke<{ readme: string; logoUrl: string }>("skill_market_preview", { id }),
  skillInstallLocal: (path: string) => invoke<SkillInstallResult>("skill_install_local", { path }),

  // computer control
  computerListProcesses: () =>
    invoke<{ ok: boolean; items: ProcessInfo[] }>("computer_list_processes"),
  computerOpenApp: (target: string) => invoke("computer_open_app", { target }),
  computerFocusWindow: (title: string) => invoke("computer_focus_window", { title }),
  computerScreenshot: () =>
    invoke<{ ok: boolean; path: string; width: number; height: number }>(
      "computer_screenshot",
    ),
  computerRunShell: (command: string, cwd?: string) =>
    invoke<{ ok: boolean; code: number; stdout: string; stderr: string }>(
      "computer_run_shell",
      { command, cwd: cwd ?? null },
    ),
  fileSearch: (scope: string, pattern: string, limit?: number) =>
    invoke<{
      ok: boolean;
      scope: string;
      pattern: string;
      count: number;
      truncated: boolean;
      files: { path: string; name: string; is_dir: boolean; size: number }[];
    }>("file_search", { scope, pattern, limit: limit ?? 30 }),
  fileRead: (path: string, maxBytes?: number) =>
    invoke<{
      ok: boolean;
      path: string;
      content: string;
      size: number;
      bytes_read: number;
      truncated: boolean;
    }>("file_read", { path, maxBytes: maxBytes ?? 200_000 }),
  llmChat: (url: string, key: string, body: string) =>
    invoke<{ ok: boolean; status: number; body: string }>("llm_chat", {
      url,
      key,
      body,
    }),
  ttsSpeech: (url: string, key: string, body: string) =>
    invoke<{
      ok: boolean;
      status: number;
      audio_b64: string;
      content_type: string;
      error?: string;
    }>("tts_speech", { url, key, body }),
};
