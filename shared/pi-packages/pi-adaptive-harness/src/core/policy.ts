/**
 * Policy: least privilege, approval, and fail-closed defaults.
 *
 * This layer complements Pi's own permission system (`pi-guard`). It does not
 * try to be a sandbox: a shell string is never "safe" because a regex matched.
 * Unknown commands are therefore treated as needing approval, and in
 * non-interactive runs they are denied rather than silently allowed.
 */

import type { HarnessConfig } from "./config.ts";
import type { ApprovalRecord } from "./state.ts";
import { isInsidePath, isSensitivePath, normalizePathForCompare } from "./redact.ts";

export type PolicyRisk = "low" | "medium" | "high";
export type PolicyAction = "allow" | "ask" | "deny";

export type CommandCategory =
  | "read-only"
  | "write-local"
  | "install"
  | "arbitrary-code"
  | "destructive"
  | "remote-write"
  | "privilege"
  | "unknown";

export interface CommandAssessment {
  category: CommandCategory;
  risk: PolicyRisk;
  reason: string;
  /** The first token of the offending segment, for the approval prompt. */
  token: string;
}

export interface PolicyContext {
  cwd: string;
  config: HarnessConfig;
  /** Allowed write roots; empty means "the project cwd". */
  allowedPaths: readonly string[];
  excludedPaths: readonly string[];
  hasUI: boolean;
  mode: "tui" | "rpc" | "json" | "print";
  approvals: readonly ApprovalRecord[];
  now?: Date;
  /** Number of subagents currently writing (for isolation checks). */
  activeWriters?: number;
  /** Whether the subagent runtime can isolate parallel writes (worktree). */
  isolationAvailable?: boolean;
}

export interface PolicyDecision {
  action: PolicyAction;
  risk: PolicyRisk;
  category: CommandCategory | "path" | "tool" | "delegation";
  reason: string;
  /** Exact action string to record when the user approves. */
  approvalAction?: string;
  approvalScope?: string;
  /** True when a matching, unexpired approval already exists. */
  preApproved?: boolean;
}

/* ------------------------------------------------------------------ */
/* Shell command classification                                        */
/* ------------------------------------------------------------------ */

interface CommandRule {
  name: string;
  category: CommandCategory;
  risk: PolicyRisk;
  /** Extra condition on the joined argument string. */
  when?: RegExp;
  /** When set, the rule only applies when this regex does NOT match. */
  unless?: RegExp;
  reason: string;
}

const DENY_COMMANDS: readonly CommandRule[] = [
  { name: "mkfs", category: "destructive", risk: "high", reason: "filesystem formatting" },
  { name: "mkfs.ext4", category: "destructive", risk: "high", reason: "filesystem formatting" },
  { name: "wipefs", category: "destructive", risk: "high", reason: "filesystem signature wipe" },
  { name: "diskpart", category: "destructive", risk: "high", reason: "disk partitioning" },
  { name: "format", category: "destructive", risk: "high", reason: "volume formatting" },
  { name: "format.com", category: "destructive", risk: "high", reason: "volume formatting" },
  { name: "shutdown", category: "destructive", risk: "high", reason: "host shutdown" },
  { name: "reboot", category: "destructive", risk: "high", reason: "host reboot" },
  { name: "halt", category: "destructive", risk: "high", reason: "host halt" },
];

const HIGH_RISK_COMMANDS: readonly CommandRule[] = [
  { name: "rm", category: "destructive", risk: "high", reason: "recursive delete", when: /(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\s+(\/|~|\$HOME|[a-z]:\\)/i },
  { name: "rm", category: "write-local", risk: "medium", reason: "file deletion" },
  { name: "rmdir", category: "write-local", risk: "medium", reason: "directory removal" },
  { name: "del", category: "write-local", risk: "medium", reason: "file deletion" },
  { name: "erase", category: "write-local", risk: "medium", reason: "file deletion" },
  { name: "remove-item", category: "write-local", risk: "medium", reason: "file deletion" },
  { name: "mv", category: "write-local", risk: "medium", reason: "file move/rename" },
  { name: "move", category: "write-local", risk: "medium", reason: "file move/rename" },
  { name: "copy", category: "write-local", risk: "medium", reason: "file copy" },
  { name: "cp", category: "write-local", risk: "medium", reason: "file copy" },
  { name: "chmod", category: "privilege", risk: "high", reason: "permission change" },
  { name: "chown", category: "privilege", risk: "high", reason: "ownership change" },
  { name: "icacls", category: "privilege", risk: "high", reason: "ACL change" },
  { name: "takeown", category: "privilege", risk: "high", reason: "ownership change" },
  { name: "sudo", category: "privilege", risk: "high", reason: "privilege escalation" },
  { name: "su", category: "privilege", risk: "high", reason: "user switch" },
  { name: "runas", category: "privilege", risk: "high", reason: "user switch" },
  { name: "set-executionpolicy", category: "privilege", risk: "high", reason: "PowerShell policy change" },
  { name: "reg", category: "privilege", risk: "high", reason: "registry modification" },
  { name: "regedit", category: "privilege", risk: "high", reason: "registry modification" },
  { name: "systemctl", category: "privilege", risk: "high", reason: "service control" },
  { name: "service", category: "privilege", risk: "high", reason: "service control" },
  { name: "stop-service", category: "privilege", risk: "high", reason: "service control" },
  { name: "stop-process", category: "privilege", risk: "high", reason: "process termination" },
  { name: "kill", category: "privilege", risk: "medium", reason: "process termination" },
  { name: "taskkill", category: "privilege", risk: "medium", reason: "process termination" },
  { name: "ssh", category: "remote-write", risk: "high", reason: "remote shell" },
  { name: "scp", category: "remote-write", risk: "high", reason: "remote copy" },
  { name: "sftp", category: "remote-write", risk: "high", reason: "remote copy" },
  { name: "rsync", category: "remote-write", risk: "high", reason: "remote sync" },
  { name: "docker", category: "privilege", risk: "medium", reason: "container control" },
  { name: "kubectl", category: "remote-write", risk: "high", reason: "cluster control" },
  { name: "helm", category: "remote-write", risk: "high", reason: "cluster control" },
  { name: "terraform", category: "remote-write", risk: "high", reason: "infrastructure change" },
  { name: "aws", category: "remote-write", risk: "high", reason: "cloud API" },
  { name: "gcloud", category: "remote-write", risk: "high", reason: "cloud API" },
  { name: "az", category: "remote-write", risk: "high", reason: "cloud API" },
  { name: "git", category: "remote-write", risk: "high", reason: "git push/remote write", when: /^\s*git\b.*\b(push|remote\s+(add|set-url)|submodule\s+update)\b/i },
  { name: "git", category: "destructive", risk: "high", reason: "history/working tree rewrite", when: /^\s*git\b.*\b(reset\s+--hard|clean\s+-[a-z]*[fd]|checkout\s+--\s+\.|restore\s+\.)\b/i },
  { name: "npm", category: "remote-write", risk: "high", reason: "package publish", when: /^\s*npm\b.*\b(publish|unpublish)\b/i },
  { name: "npm", category: "install", risk: "medium", reason: "dependency install", when: /^\s*npm\b.*\b(install|i|add|ci)\b/i },
  { name: "pnpm", category: "install", risk: "medium", reason: "dependency install", when: /^\s*pnpm\b.*\b(install|i|add)\b/i },
  { name: "yarn", category: "install", risk: "medium", reason: "dependency install", when: /^\s*yarn\b.*\b(add|install)\b/i },
  { name: "pip", category: "install", risk: "medium", reason: "dependency install", when: /^\s*pip3?\b.*\binstall\b/i },
  { name: "uv", category: "install", risk: "medium", reason: "dependency install", when: /^\s*uv\b.*\b(add|sync|pip\s+install)\b/i },
  { name: "cargo", category: "install", risk: "medium", reason: "crate install", when: /^\s*cargo\b.*\binstall\b/i },
  { name: "go", category: "install", risk: "medium", reason: "module install", when: /^\s*go\b.*\bget\b/i },
  { name: "curl", category: "remote-write", risk: "medium", reason: "network request", when: /(-X|--request)\s*(POST|PUT|PATCH|DELETE)|(-d|--data)\b/i },
  { name: "wget", category: "remote-write", risk: "medium", reason: "download to disk" },
  { name: "invoke-webrequest", category: "remote-write", risk: "medium", reason: "download/request" },
  { name: "invoke-restmethod", category: "remote-write", risk: "high", reason: "network request (may write)" },
  { name: "node", category: "arbitrary-code", risk: "medium", reason: "inline code execution", when: /\s(-e|--eval)\b/ },
  { name: "python", category: "arbitrary-code", risk: "medium", reason: "inline code execution", when: /\s(-c|--command)\b/ },
  { name: "python3", category: "arbitrary-code", risk: "medium", reason: "inline code execution", when: /\s(-c|--command)\b/ },
  { name: "pwsh", category: "arbitrary-code", risk: "high", reason: "nested shell" },
  { name: "powershell", category: "arbitrary-code", risk: "high", reason: "nested shell" },
  { name: "bash", category: "arbitrary-code", risk: "high", reason: "nested shell" },
  { name: "sh", category: "arbitrary-code", risk: "high", reason: "nested shell" },
  { name: "zsh", category: "arbitrary-code", risk: "high", reason: "nested shell" },
  { name: "cmd", category: "arbitrary-code", risk: "high", reason: "nested shell" },
  { name: "eval", category: "arbitrary-code", risk: "high", reason: "dynamic code evaluation" },
  { name: "invoke-expression", category: "arbitrary-code", risk: "high", reason: "dynamic code evaluation" },
  { name: "iex", category: "arbitrary-code", risk: "high", reason: "dynamic code evaluation" },
];

const READ_ONLY_COMMANDS = new Set([
  "ls",
  "dir",
  "pwd",
  "cd",
  "cat",
  "type",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "rg",
  "find",
  "fd",
  "which",
  "where",
  "whoami",
  "hostname",
  "date",
  "wc",
  "tree",
  "stat",
  "file",
  "echo",
  "printf",
  "true",
  "node",
  "npm",
  "pnpm",
  "yarn",
  "git",
  "python",
  "python3",
  "cargo",
  "go",
  "dotnet",
  "java",
  "mvn",
  "gradle",
  "pytest",
  "vitest",
  "jest",
  "tsc",
  "eslint",
  "biome",
  "ruff",
  "black",
  "mypy",
]);

/** Read-only subcommands for tools that can also write. */
const READ_ONLY_SUBCOMMANDS: Record<string, readonly string[]> = {
  git: ["status", "log", "diff", "show", "rev-parse", "ls-files", "remote -v", "branch", "describe", "blame"],
  npm: [
    "ls",
    "list",
    "view",
    "test",
    "run test",
    "run lint",
    "run typecheck",
    "run build",
    "--version",
    "-v",
  ],
  pnpm: ["test", "run test", "run lint", "run typecheck", "run build", "--version", "-v"],
  yarn: ["test", "run test", "run lint", "run typecheck", "run build", "--version", "-v"],
  node: ["--version", "-v", "--check", "--test", "--test-only", "--experimental-test-coverage"],
  python: ["--version"],
  python3: ["--version"],
  cargo: ["check", "clippy", "test", "build", "fmt", "--version"],
  go: ["test", "build", "vet", "version"],
  tsc: ["--version", "--noEmit"],
  dotnet: ["test", "build", "--version"],
  mvn: ["test", "verify", "compile", "--version"],
  gradle: ["test", "build", "--version"],
  docker: ["ps", "images", "version", "inspect", "logs"],
};

const PIPE_TO_SHELL_RE = /\|\s*(sudo\s+)?(sh|bash|zsh|pwsh|powershell|cmd|iex|python3?|node)\b/i;
const ENV_PREFIX_RE = /^(\s*[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/;
const WRAPPER_COMMANDS = new Set(["env", "time", "nohup", "command", "exec", "xargs", "nice", "ionice", "stdbuf"]);

/**
 * Split a command line into segments at top-level `&&`, `||`, `;`, `|` and
 * newlines. Quoted text is preserved verbatim, so `grep -E "a|b"` and
 * `echo "x; rm -rf /"` stay single segments. Subshells (`$(…)`, backticks) are
 * not parsed; the conservative unknown-command rule still applies to them.
 */
export function splitCommandSegments(command: string): string[] {
  const normalized = command.replace(/\\\r?\n/g, " ");
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  const flush = (): void => {
    const trimmed = current.trim();
    if (trimmed.length > 0) segments.push(trimmed);
    current = "";
  };

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i] ?? "";
    const next = normalized[i + 1] ?? "";

    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      current += ch;
      if (ch === "\\" && next !== "") {
        current += next;
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "&") {
      if (next === "&") {
        flush();
        i += 1;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "|") {
      flush();
      if (next === "|") i += 1;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      flush();
      continue;
    }
    current += ch;
  }
  flush();
  return segments;
}

function firstToken(segment: string): string {
  const withoutEnv = segment.replace(ENV_PREFIX_RE, "");
  const match = /^[^\s"']+/.exec(withoutEnv);
  if (!match) return "";
  let token = match[0].replace(/^["']|["']$/g, "");
  token = token.replace(/^.*[\\/]/, "");
  token = token.toLowerCase().replace(/\.exe$/, "");
  return token;
}

function assessSegment(segment: string): CommandAssessment {
  if (PIPE_TO_SHELL_RE.test(segment)) {
    return { category: "arbitrary-code", risk: "high", reason: "pipes downloaded content into a shell", token: "pipe-to-shell" };
  }
  let token = firstToken(segment);
  // Unwrap common prefixes (env/time/nohup/xargs ... cmd) and leading
  // VAR=value assignments, which can appear after the wrapper.
  const words = segment.trim().split(/\s+/);
  let index = 0;
  for (;;) {
    const word = words[index]?.toLowerCase() ?? "";
    if (WRAPPER_COMMANDS.has(word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index] ?? "")) {
      index += 1;
      continue;
    }
    break;
  }
  if (index > 0 && words[index]) token = (words[index] ?? "").replace(/^.*[\\/]/, "").toLowerCase();

  if (!token) return { category: "unknown", risk: "medium", reason: "empty or unparseable command", token: segment.slice(0, 40) };

  const denyRule = DENY_COMMANDS.find((rule) => rule.name === token && (!rule.when || rule.when.test(segment)));
  if (denyRule) return { category: denyRule.category, risk: denyRule.risk, reason: denyRule.reason, token };

  for (const rule of HIGH_RISK_COMMANDS) {
    if (rule.name !== token) continue;
    if (rule.when && !rule.when.test(segment)) continue;
    if (rule.unless && rule.unless.test(segment)) continue;
    return { category: rule.category, risk: rule.risk, reason: rule.reason, token };
  }

  if (READ_ONLY_COMMANDS.has(token)) {
    const subcommands = READ_ONLY_SUBCOMMANDS[token];
    if (!subcommands) return { category: "read-only", risk: "low", reason: "known read-only command", token };
    const rest = segment.slice(segment.toLowerCase().indexOf(token) + token.length).trim();
    const readOnly = subcommands.some((sub) => rest === sub || rest.startsWith(`${sub} `));
    if (readOnly) return { category: "read-only", risk: "low", reason: "known read-only invocation", token };
    // Unknown subcommand of a known tool: allow test/build scripts but flag the rest.
    if (/^(run\s+)?(test|lint|typecheck|build|check|fmt|format)\b/.test(rest) || /(^|\/)(node_modules\/\.bin|bin)\//.test(segment)) {
      return { category: "read-only", risk: "low", reason: "project script (no known write)", token };
    }
    return { category: "unknown", risk: "medium", reason: `unrecognized "${token}" subcommand`, token };
  }

  return { category: "unknown", risk: "medium", reason: `unrecognized command "${token}"`, token };
}

/**
 * Assess a shell command line. The *maximum* risk across segments wins, so
 * `ls && rm -rf /` is still destructive.
 */
export function assessBashCommand(command: string): CommandAssessment {
  const segments = splitCommandSegments(command);
  if (segments.length === 0) return { category: "unknown", risk: "medium", reason: "empty command", token: "" };
  let worst = assessSegment(segments[0] ?? "");
  const rank: Record<PolicyRisk, number> = { low: 0, medium: 1, high: 2 };
  for (const segment of segments.slice(1)) {
    const current = assessSegment(segment);
    if (rank[current.risk] > rank[worst.risk]) worst = current;
  }
  return worst;
}

/** Whether the command has any effect beyond reading. */
export function isReadOnlyCommand(command: string): boolean {
  return assessBashCommand(command).category === "read-only";
}

/* ------------------------------------------------------------------ */
/* Path policy                                                         */
/* ------------------------------------------------------------------ */

export interface PathAssessment {
  allowed: boolean;
  risk: PolicyRisk;
  reason: string;
  resolved: string;
}

/** Collapse `.` and `..` segments so a traversal cannot dodge a root check. */
function collapseDotSegments(p: string): string {
  const out: string[] = [];
  const parts = p.split("/");
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    if (part === "") {
      if (i === 0) out.push("");
      continue;
    }
    if (part === ".") continue;
    if (part === "..") {
      const isRoot = out.length === 1 && (out[0] === "" || /^[a-z]:$/i.test(out[0] ?? ""));
      if (!isRoot && out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  const joined = out.join("/");
  return joined === "" ? "/" : joined;
}

/** Resolve a possibly relative target against cwd, normalized for comparison. */
function resolveTarget(targetPath: string, cwd: string): string {
  const normalizedInput = targetPath.replace(/\\/g, "/");
  const absolute = normalizedInput.startsWith("/") || /^[a-z]:\//i.test(normalizedInput);
  const resolved = absolute ? normalizedInput : `${cwd.replace(/\\/g, "/")}/${normalizedInput}`;
  return normalizePathForCompare(collapseDotSegments(resolved));
}

export function assessPath(
  targetPath: string,
  ctx: Pick<PolicyContext, "cwd" | "allowedPaths" | "excludedPaths">,
): PathAssessment {
  return assessPathInternal(targetPath, ctx, false);
}

/**
 * `ignoreRoots` defers only the *root scope* to Pi's permission layer. The
 * credential/secret deny list and task-scope exclusions stay enforced, because
 * they are a redundant floor that the harness never trades away.
 */
function assessPathInternal(
  targetPath: string,
  ctx: Pick<PolicyContext, "cwd" | "allowedPaths" | "excludedPaths">,
  ignoreRoots: boolean,
): PathAssessment {
  const cleaned = resolveTarget(targetPath, ctx.cwd);

  if (isSensitivePath(cleaned)) {
    return { allowed: false, risk: "high", reason: "sensitive file (credentials/keys) is out of bounds", resolved: cleaned };
  }
  for (const excluded of ctx.excludedPaths) {
    if (isInsidePath(cleaned, excluded)) {
      return { allowed: false, risk: "high", reason: `path is excluded by policy: ${excluded}`, resolved: cleaned };
    }
  }
  if (ignoreRoots) {
    return { allowed: true, risk: "low", reason: "root scope deferred to Pi permissions", resolved: cleaned };
  }
  const roots = ctx.allowedPaths.length > 0 ? ctx.allowedPaths : [ctx.cwd];
  const inside = roots.some((root) => isInsidePath(cleaned, root));
  if (!inside) {
    return { allowed: false, risk: "medium", reason: `path escapes the allowed roots (${roots.join(", ")})`, resolved: cleaned };
  }
  return { allowed: true, risk: "low", reason: "inside allowed scope", resolved: cleaned };
}

/* ------------------------------------------------------------------ */
/* Approvals                                                           */
/* ------------------------------------------------------------------ */

export const DEFAULT_APPROVAL_TTL_MINUTES = 30;

export function makeApproval(action: string, scope: string, now: Date = new Date()): ApprovalRecord {
  return {
    id: `ap-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    action,
    scope,
    grantedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + DEFAULT_APPROVAL_TTL_MINUTES * 60000).toISOString(),
    grantedBy: "human",
  };
}

export function findMatchingApproval(
  approvals: readonly ApprovalRecord[],
  action: string,
  scope: string,
  now: Date = new Date(),
): ApprovalRecord | undefined {
  return approvals.find((approval) => {
    if (approval.action !== action) return false;
    if (Date.parse(approval.expiresAt) <= now.getTime()) return false;
    return isInsidePath(scope, approval.scope) || normalizePathForCompare(scope) === normalizePathForCompare(approval.scope);
  });
}

/* ------------------------------------------------------------------ */
/* Tool call evaluation                                                */
/* ------------------------------------------------------------------ */

export interface ToolCallDescriptor {
  toolName: string;
  input: Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function pathFromInput(input: Record<string, unknown>): string | undefined {
  for (const key of ["path", "file_path", "filePath", "file"]) {
    const value = asString(input[key]);
    if (value) return value;
  }
  return undefined;
}

function commandFromInput(input: Record<string, unknown>): string | undefined {
  for (const key of ["command", "cmd", "script"]) {
    const value = asString(input[key]);
    if (value) return value;
  }
  return undefined;
}

const WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "multiedit", "notebook_edit"]);
/**
 * Roles verified as read-only. Anything else — including an unknown role — is
 * treated as a writer, so the isolation rule fails closed.
 */
const READ_ONLY_ROLES = new Set(["scout", "planner", "reviewer", "researcher"]);

export function isWriterRole(role: string): boolean {
  return !READ_ONLY_ROLES.has(role.toLowerCase());
}
const READ_TOOLS = new Set(["read", "ls", "find", "grep", "glob", "lsp_navigation", "read_symbol", "read_enclosing"]);

/** Only path tools already governed by the harness can consume directory grants. */
export function policyTarget(call: ToolCallDescriptor): string | undefined {
  return READ_TOOLS.has(call.toolName) || WRITE_TOOLS.has(call.toolName) ? pathFromInput(call.input) : undefined;
}

function interactionAllowsAsking(ctx: PolicyContext): boolean {
  return ctx.hasUI && (ctx.mode === "tui" || ctx.mode === "rpc");
}

function decideAskOrDeny(_reason: string, ctx: PolicyContext): PolicyAction {
  if (!interactionAllowsAsking(ctx)) return "deny";
  return "ask";
}

export function evaluateToolCall(call: ToolCallDescriptor, ctx: PolicyContext): PolicyDecision {
  const { toolName, input } = call;
  const approvalScope = ctx.cwd;

  if (toolName === "bash" || toolName === "powershell") {
    const command = commandFromInput(input) ?? "";
    const assessment = assessBashCommand(command);
    const action = `bash:${assessment.token}`;

    if (ctx.config.safety.deferCommandsToPi) {
      // The user's Pi permission layer (`pi-guard`) owns allow/ask/deny for
      // commands. The harness keeps classifying so the risk lands in the trace
      // as evidence, but it never asks or blocks on its own — otherwise the
      // global permission config would not be the single authority.
      return {
        action: "allow",
        risk: assessment.risk,
        category: assessment.category,
        reason: `${assessment.reason} (command policy deferred to Pi permissions)`,
      };
    }

    if (assessment.risk === "high") {
      if (!ctx.config.safety.approveDestructive) {
        return { action: "deny", risk: "high", category: assessment.category, reason: `${assessment.reason} (destructive operations disabled by config)` };
      }
      const approved = findMatchingApproval(ctx.approvals, action, approvalScope, ctx.now);
      if (approved) {
        return { action: "allow", risk: "high", category: assessment.category, reason: `${assessment.reason} (approved ${approved.grantedAt})`, preApproved: true, approvalAction: action, approvalScope };
      }
      return {
        action: decideAskOrDeny(assessment.reason, ctx),
        risk: "high",
        category: assessment.category,
        reason: assessment.reason,
        approvalAction: action,
        approvalScope,
      };
    }

    if (assessment.risk === "medium") {
      const approved = findMatchingApproval(ctx.approvals, action, approvalScope, ctx.now);
      if (approved) {
        return { action: "allow", risk: "medium", category: assessment.category, reason: `${assessment.reason} (approved)`, preApproved: true, approvalAction: action, approvalScope };
      }
      return {
        action: decideAskOrDeny(assessment.reason, ctx),
        risk: "medium",
        category: assessment.category,
        reason: assessment.reason,
        approvalAction: action,
        approvalScope,
      };
    }

    return { action: "allow", risk: "low", category: assessment.category, reason: assessment.reason };
  }

  const targetPath = pathFromInput(input);

  if (READ_TOOLS.has(toolName) && targetPath) {
    if (ctx.config.safety.deferReadPathsToPi) {
      // Pi's permission layer owns the root scope for reads. The harness still
      // refuses credentials/secrets and task-scope exclusions: that floor is
      // deliberately not delegated.
      const assessment = assessPathInternal(targetPath, ctx, true);
      if (!assessment.allowed) {
        return { action: "deny", risk: assessment.risk, category: "path", reason: assessment.reason };
      }
      return { action: "allow", risk: "low", category: "path", reason: "read policy deferred to Pi permissions" };
    }
    const assessment = assessPath(targetPath, ctx);
    if (!assessment.allowed) {
      return { action: "deny", risk: assessment.risk, category: "path", reason: assessment.reason };
    }
    return { action: "allow", risk: "low", category: "path", reason: "read inside scope" };
  }

  if (WRITE_TOOLS.has(toolName) && targetPath) {
    // Note: `apply_patch` / `multiedit` / `notebook_edit` carry paths inside a
    // patch body, so `pathFromInput` returns undefined and the call falls through
    // to the generic allow below. Those names are not registered by Pi 1.7.0;
    // if a plugin adds them, Pi's own permission layer still decides. See
    // docs/security.md (residual risks) before relying on this branch for them.
    const assessment = assessPath(targetPath, ctx);
    if (!assessment.allowed) {
      return { action: "deny", risk: "high", category: "path", reason: assessment.reason };
    }
    const action = `write:${assessment.resolved}`;
    const approved = findMatchingApproval(ctx.approvals, action, assessment.resolved, ctx.now);
    if (approved) {
      return { action: "allow", risk: "medium", category: "path", reason: "write approved", preApproved: true, approvalAction: action, approvalScope: assessment.resolved };
    }
    // Writes inside the project are allowed by default; the harness relies on
    // git diff + gates for review. Scope escapes were denied above.
    return { action: "allow", risk: "low", category: "path", reason: "write inside scope" };
  }

  if (toolName === "subagent") {
    const writers = ctx.activeWriters ?? 0;
    const role = asString(input.agent) ?? "unknown";
    const isWriter = isWriterRole(role);
    // Only *parallel writes* need isolation. A read-only role, or the first
    // writer, is allowed; a second concurrent writer without worktree support
    // is refused rather than silently sharing the working tree.
    if (isWriter && writers >= 1 && ctx.config.safety.requireIsolatedParallelWrites && ctx.isolationAvailable === false) {
      return {
        action: "deny",
        risk: "high",
        category: "delegation",
        reason: `parallel write delegation (role "${role}") requires worktree isolation, which is unavailable in this environment`,
      };
    }
    return {
      action: "allow",
      risk: isWriter ? "medium" : "low",
      category: "delegation",
      reason: isWriter ? "first writer delegation" : "read-only delegation",
    };
  }

  // Unknown tools: allowed (Pi's own permission layer still applies), but the
  // harness records them. We never silently *widen* access here.
  return { action: "allow", risk: "low", category: "tool", reason: "no harness policy rule; deferring to Pi permissions" };
}

/** Human readable policy summary for `/harness doctor`. */
export function describePolicy(ctx: Pick<PolicyContext, "config" | "allowedPaths" | "excludedPaths">): string[] {
  const commandsDeferred = ctx.config.safety.deferCommandsToPi;
  const lines = [
    `commands: ${commandsDeferred ? "deferred to Pi permissions (pi-guard)" : "harness approval policy"}`,
    `read paths: ${ctx.config.safety.deferReadPathsToPi ? "root scope deferred to Pi permissions (pi-guard); credentials still denied" : "restricted to the allowed roots"}`,
    // The approval knobs only govern the harness' own command classification;
    // reporting them as if they were enforced would be dishonest once that
    // classification is delegated to guard.
    ...(commandsDeferred
      ? ["destructive/remote approvals: not enforced by the harness (guard decides)"]
      : [
          `destructive approvals: ${ctx.config.safety.approveDestructive ? "required" : "blocked"}`,
          `remote writes: ${ctx.config.safety.approveRemoteWrites ? "require approval" : "blocked"}`,
          `non-interactive policy: ${ctx.config.safety.nonInteractivePolicy}`,
        ]),
    `base write roots: ${ctx.allowedPaths.length > 0 ? ctx.allowedPaths.join(", ") : "(project cwd)"}; additional roots: /harness dirs list`,
    `excluded: ${ctx.excludedPaths.length > 0 ? ctx.excludedPaths.join(", ") : "(none)"}`,
  ];
  return lines;
}
