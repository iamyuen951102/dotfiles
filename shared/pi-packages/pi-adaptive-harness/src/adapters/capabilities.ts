/**
 * Capability detection.
 *
 * Everything is derived from the live Pi registries (`getAllTools`,
 * `getCommands`, `getSettings`) plus environment variables. Nothing is
 * hard-coded per plugin version: a renamed tool degrades the feature instead of
 * breaking the harness.
 */

import type { CapabilitySummary } from "../core/report.ts";
import type { PiApiLike, PiToolInfo } from "./pi-types.ts";

export interface PluginSnapshot {
  /** Installed package sources from settings.json (`npm:...`, `git:...`). */
  packages: string[];
  tools: PiToolInfo[];
  commands: string[];
}

export interface CapabilityReport {
  summary: CapabilitySummary;
  plugins: PluginSnapshot;
  /** Tool name -> owning source, for the tools command and doctor. */
  toolSources: Record<string, string>;
  /** True when a supported terminal multiplexer is present (subagent pane runtime). */
  multiplexer: string | undefined;
  /** Tool names this harness knows how to integrate with. */
  knownIntegrations: {
    contextMode: string[];
    lens: string[];
    mcp: string[];
    web: string[];
    subagents: string[];
  };
}

const MUX_ENV: readonly { name: string; env: string }[] = [
  { name: "cmux", env: "CMUX_SOCKET_PATH" },
  { name: "tmux", env: "TMUX" },
  { name: "zellij", env: "ZELLIJ" },
  { name: "wezterm", env: "WEZTERM_UNIX_SOCKET" },
];

export function detectMultiplexer(env: Record<string, string | undefined> = process.env): string | undefined {
  const pref = (env.PI_SUBAGENT_MUX ?? "").trim().toLowerCase();
  if (["cmux", "tmux", "zellij", "wezterm"].includes(pref)) return pref;
  for (const mux of MUX_ENV) {
    if (env[mux.env]) return mux.name;
  }
  return undefined;
}

function readPackages(settings: unknown): string[] {
  if (settings === null || typeof settings !== "object") return [];
  const packages = (settings as Record<string, unknown>).packages;
  if (!Array.isArray(packages)) return [];
  return packages
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry !== null && typeof entry === "object") {
        const source = (entry as Record<string, unknown>).source;
        return typeof source === "string" ? source : undefined;
      }
      return undefined;
    })
    .filter((value): value is string => typeof value === "string");
}

function toolMatches(tool: PiToolInfo, names: readonly string[]): boolean {
  return names.includes(tool.name) || names.some((name) => name.endsWith("*") && tool.name.startsWith(name.slice(0, -1)));
}

const KNOWN = {
  contextMode: ["ctx_search", "ctx_execute", "ctx_batch_execute", "ctx_index", "ctx_stats", "ctx_doctor"],
  lens: ["lens_diagnostics", "lsp_navigation", "symbol_search", "module_report", "project_report", "ast_grep_search"],
  mcp: ["mcp__*"],
  web: ["web_search", "web_fetch", "fetch_content", "get_search_content", "source_check"],
  subagents: ["subagent", "subagents_list", "subagent_resume", "subagent_interrupt"],
} as const;

export function detectCapabilities(pi: PiApiLike, env: Record<string, string | undefined> = process.env): CapabilityReport {
  const tools = pi.getAllTools();
  const commands = pi.getCommands().map((command) => command.name);
  const packages = readPackages(pi.getSettings());

  const has = (names: readonly string[]): string[] => tools.filter((tool) => toolMatches(tool, names)).map((tool) => tool.name);

  const contextModeTools = has(KNOWN.contextMode);
  const lensTools = has(KNOWN.lens);
  const mcpTools = has(KNOWN.mcp);
  const webTools = has(KNOWN.web);
  const subagentTools = has(KNOWN.subagents);
  const multiplexer = detectMultiplexer(env);

  // The subagent extension needs the tool *and* a multiplexer to spawn panes.
  const delegationAvailable = subagentTools.includes("subagent") && multiplexer !== undefined;
  const delegationReason = delegationAvailable
    ? undefined
    : subagentTools.length === 0
      ? "subagent tool not registered (pi-interactive-subagents not installed)"
      : "no supported terminal multiplexer (cmux/tmux/zellij/WezTerm); delegation will fail at spawn time";

  const toolSources: Record<string, string> = {};
  for (const tool of tools) toolSources[tool.name] = tool.sourceInfo?.source ?? tool.sourceInfo?.path ?? "unknown";

  const summary: CapabilitySummary = {
    subagents: delegationAvailable,
    contextMode: contextModeTools.length > 0,
    lens: lensTools.length > 0,
    mcp: mcpTools.length > 0,
    web: webTools.length > 0,
    multiAgent: delegationAvailable,
  };
  if (delegationReason) summary.delegationReason = delegationReason;

  return {
    summary,
    plugins: { packages, tools, commands },
    toolSources,
    multiplexer,
    knownIntegrations: {
      contextMode: contextModeTools,
      lens: lensTools,
      mcp: mcpTools,
      web: webTools,
      subagents: subagentTools,
    },
  };
}

export function emptyCapabilityReport(): CapabilityReport {
  return {
    summary: {
      subagents: false,
      delegationReason: "capabilities not detected yet",
      contextMode: false,
      lens: false,
      mcp: false,
      web: false,
      multiAgent: false,
    },
    plugins: { packages: [], tools: [], commands: [] },
    toolSources: {},
    multiplexer: undefined,
    knownIntegrations: { contextMode: [], lens: [], mcp: [], web: [], subagents: [] },
  };
}

/** Package-level facts used by `/harness doctor` without network access. */
export function describePackageSource(source: string): { kind: "npm" | "git" | "local"; name: string; pinned: boolean } {
  if (source.startsWith("npm:")) {
    const rest = source.slice(4);
    const at = rest.lastIndexOf("@");
    const hasVersion = at > 0;
    return { kind: "npm", name: hasVersion ? rest.slice(0, at) : rest, pinned: hasVersion };
  }
  if (source.startsWith("git:") || source.startsWith("https://")) {
    return { kind: "git", name: source.replace(/^git:/, ""), pinned: /@[0-9a-f]{7,40}$|@v\d/.test(source) };
  }
  return { kind: "local", name: source, pinned: false };
}
