import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  MarketMcpItem,
  MarketServerConfigEntry,
  McpServerRow,
} from "../../types";

export type Tab = "skills" | "mcp";
export type Pane = "installed" | "market";

export interface McpDraft {
  id?: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  argsText: string;
  envText: string;
  url: string;
  headersText: string;
  auto_approve: boolean;
  connectAfter: boolean;
  description?: string;
  logoUrl?: string;
}

export function msg(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export function fileUrl(raw: unknown) {
  const target = String(raw ?? "");
  if (!target) return "";
  if (target.startsWith("http://") || target.startsWith("https://")) return target;
  return convertFileSrc(target);
}

export function openExternal(url: unknown) {
  const target = String(url ?? "");
  if (target.startsWith("http://") || target.startsWith("https://")) {
    openUrl(target).catch(() => undefined);
  }
}

export function parsePairs(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf("=");
    if (i <= 0) continue;
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

export function pairsText(map: Record<string, string>) {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

export function argsText(args: string[]) {
  return args.join("\n");
}

export function fmtCount(raw: unknown) {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)} 亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万`;
  return String(n);
}

export function emptyDraft(): McpDraft {
  return {
    name: "",
    transport: "stdio",
    command: "",
    argsText: "",
    envText: "",
    url: "",
    headersText: "",
    auto_approve: false,
    connectAfter: true,
    description: "",
    logoUrl: "",
  };
}

export function draftFromServer(s: McpServerRow): McpDraft {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command,
    argsText: argsText(s.args ?? []),
    envText: pairsText(s.env ?? {}),
    url: s.url,
    headersText: pairsText(s.headers ?? {}),
    auto_approve: s.auto_approve === 1,
    connectAfter: s.status === "ready",
    description: s.description ?? "",
    logoUrl: "",
  };
}

export function draftFromMarket(item: MarketMcpItem): McpDraft {
  // 魔搭目录提供 server_config：stdio 给 command/args，托管服务给 url
  const serverConfig = Array.isArray(item?.serverConfig) ? item.serverConfig : [];
  const config = serverConfig[0] ?? null;
  if (config) {
    const entries: MarketServerConfigEntry[] =
      config?.mcpServers && typeof config.mcpServers === "object"
        ? Object.values(config.mcpServers)
        : [];
    const entry = entries[0] ?? null;
    const params =
      config?.parameters && typeof config.parameters === "object" ? config.parameters : {};
    const envLines: string[] = [];
    const headerLines: string[] = [];
    for (const key of Object.keys(params)) {
      const p = params[key];
      const name = String(p?.name || key);
      const line = `${name}=`;
      if (p?.in === "header") headerLines.push(line);
      else envLines.push(line);
    }
    const isStdio = Boolean(entry?.command);
    return {
      name: String(item?.title || item?.name || ""),
      transport: isStdio ? "stdio" : "http",
      command: isStdio ? String(entry?.command ?? "") : "",
      argsText: isStdio
        ? argsText((Array.isArray(entry?.args) ? entry.args : []).map(String))
        : "",
      envText: isStdio ? envLines.join("\n") : "",
      url: isStdio ? "" : String(entry?.url ?? ""),
      headersText: isStdio ? "" : headerLines.join("\n"),
      auto_approve: false,
      connectAfter: true,
      description: String(item?.description ?? ""),
      logoUrl: String(item?.logoUrl ?? ""),
    };
  }

  const packages = Array.isArray(item?.packages) ? item.packages : [];
  const remotes = Array.isArray(item?.remotes) ? item.remotes : [];
  const remote = remotes[0] ?? null;
  const pkg =
    packages.find((p) => p?.runtimeHint) ??
    packages.find((p) => p?.registryType === "npm") ??
    packages[0] ??
    null;

  let command = "";
  let args: string[] = [];
  let envText = "";
  if (pkg) {
    const hint =
      pkg.runtimeHint ||
      (pkg.registryType === "npm"
        ? "npx"
        : pkg.registryType === "pypi"
          ? "uvx"
          : "docker");
    command = hint;
    const extra = (Array.isArray(pkg.runtimeArguments) ? pkg.runtimeArguments : [])
      .map((x) => String(x?.value ?? ""))
      .filter(Boolean);
    if (hint === "npx") args = ["-y", String(pkg.identifier ?? ""), ...extra];
    else if (hint === "uvx") args = [String(pkg.identifier ?? ""), ...extra];
    else if (hint === "docker")
      args = ["run", "-i", "--rm", String(pkg.identifier ?? ""), ...extra];
    else args = [String(pkg.identifier ?? ""), ...extra];
    args = args.filter((x) => x.trim().length > 0);
    envText = (Array.isArray(pkg.environmentVariables) ? pkg.environmentVariables : [])
      .map((e) => `${e?.name ?? ""}=${e?.default ?? ""}`)
      .filter((x) => !x.startsWith("="))
      .join("\n");
  }

  return {
    name: String(item?.title || item?.name || ""),
    transport: remote ? "http" : "stdio",
    command,
    argsText: argsText(args),
    envText,
    url: String(remote?.url ?? ""),
    headersText: "",
    auto_approve: false,
    connectAfter: true,
    description: String(item?.description ?? ""),
    logoUrl: String(item?.logoUrl ?? ""),
  };
}

export const STATUS_LABEL: Record<string, string> = {
  ready: "已连接",
  connecting: "连接中",
  error: "连接失败",
  stopped: "未连接",
};
