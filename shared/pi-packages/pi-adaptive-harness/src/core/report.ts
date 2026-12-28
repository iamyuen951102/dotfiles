/**
 * Rendering for `/harness` output.
 *
 * Pure string building so every command's output can be snapshot-tested.
 * Nothing here reads state, clocks, or environment.
 */

import type { HarnessConfig } from "./config.ts";
import { MODEL_ALIASES } from "./config.ts";
import type { BudgetStatus } from "./budget.ts";
import type { ContextAdvice } from "./checkpoint.ts";
import type { GateResult } from "./gates.ts";
import type { RouteDecision } from "./router.ts";
import type { TaskRecord } from "./state.ts";
import { completionReadiness } from "./state.ts";

export interface StatusInput {
  config: HarnessConfig;
  task: TaskRecord | undefined;
  budget: readonly BudgetStatus[];
  route: RouteDecision | undefined;
  contextAdvice: ContextAdvice | undefined;
  capabilities: CapabilitySummary;
  toolsActive: number;
  toolsTotal: number;
  disabled: boolean;
  configIssues: readonly string[];
}

export interface CapabilitySummary {
  subagents: boolean;
  delegationReason?: string;
  contextMode: boolean;
  lens: boolean;
  mcp: boolean;
  web: boolean;
  multiAgent: boolean;
}

export function formatStatus(input: StatusInput): string[] {
  const { config, task, route, contextAdvice, capabilities } = input;
  const lines: string[] = [];
  lines.push(`harness  ${input.disabled ? "DISABLED" : "enabled"}  mode=${config.mode}`);
  if (route) lines.push(`route    ${route.mode} · risk=${route.risk} · confidence=${route.confidence} — ${route.reason}`);
  if (task) {
    const readiness = completionReadiness(task);
    lines.push(`task     ${task.taskId} · ${task.status} · v${task.version} · ${task.mode}`);
    lines.push(`objective ${task.objective.slice(0, 120)}`);
    if (task.steps.length > 0) {
      const done = task.steps.filter((s) => s.status === "done").length;
      lines.push(`steps    ${done}/${task.steps.length} done${readiness.pendingSteps.length > 0 ? ` · pending ${readiness.pendingSteps.join(", ")}` : ""}`);
    }
    if (readiness.unresolvedCriteria.length > 0) {
      lines.push(`accept   unresolved ${readiness.unresolvedCriteria.join(", ")}`);
    } else {
      lines.push("accept   all criteria satisfied");
    }
    if (task.blockedReason) lines.push(`blocked  ${task.blockedReason}`);
  } else {
    lines.push("task     (none — next request will be routed)");
  }
  lines.push(`budget   ${input.budget.map((b) => `${b.counter} ${b.used}/${b.limit}${b.soft ? "~" : ""}`).join(" · ")}`);
  if (contextAdvice) lines.push(`context  ${contextAdvice.message}`);
  lines.push(`tools    ${input.toolsActive}/${input.toolsTotal} active`);
  lines.push(
    `plugins  ${[
      `context-mode=${capabilities.contextMode ? "yes" : "no"}`,
      `lens=${capabilities.lens ? "yes" : "no"}`,
      `mcp=${capabilities.mcp ? "yes" : "no"}`,
      `web=${capabilities.web ? "yes" : "no"}`,
      `subagents=${capabilities.subagents ? "yes" : "no"}`,
    ].join(" · ")}`,
  );
  if (!capabilities.subagents && capabilities.delegationReason) {
    lines.push(`degraded ${capabilities.delegationReason}`);
  }
  if (input.configIssues.length > 0) lines.push(`config   ${input.configIssues.length} issue(s) — run /harness config`);
  return lines;
}

export function formatPlan(task: TaskRecord | undefined, gates: readonly GateResult[] | undefined): string[] {
  if (!task) return ["no active task — run a prompt and the harness will create one"];
  const lines: string[] = [`task ${task.taskId} · ${task.mode} · ${task.status}`];
  lines.push(`objective: ${task.objective}`);
  lines.push("acceptance:");
  for (const c of task.acceptanceCriteria) lines.push(`  ${c.id} [${c.status}] ${c.description}`);
  if (task.steps.length > 0) {
    lines.push("steps:");
    for (const s of task.steps) {
      const deps = s.dependsOn.length > 0 ? ` (after ${s.dependsOn.join(", ")})` : "";
      lines.push(`  ${s.id} [${s.status}] ${s.role}: ${s.title}${deps}`);
    }
  }
  if (gates && gates.length > 0) {
    lines.push("gates:");
    for (const g of gates) lines.push(`  ${g.id} [${g.status}]${g.required ? " *" : ""} ${g.detail}`);
  }
  return lines;
}

export interface ConfigReportInput {
  config: HarnessConfig;
  applied: Record<string, string>;
  issues: readonly { path: string; message: string; severity: string }[];
  sources: readonly { name: string; path: string; present: boolean }[];
}

export function formatConfigReport(input: ConfigReportInput): string[] {
  const lines: string[] = ["config sources (low → high precedence):"];
  for (const source of input.sources) {
    lines.push(`  ${source.present ? "found " : "absent"}  ${source.name}  ${source.path}`);
  }
  if (input.issues.length > 0) {
    lines.push("issues:");
    for (const issue of input.issues) lines.push(`  [${issue.severity}] ${issue.path}: ${issue.message}`);
  }
  lines.push(`effective mode=${input.config.mode} enabled=${input.config.enabled}`);
  lines.push(
    `limits   ${Object.entries(input.config.limits)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ")}`,
  );
  // Only real layer wins are reported: every key is "applied" by `defaults`,
  // so listing those would bury the values the user actually set.
  const overridden = Object.entries(input.applied).filter(([, layer]) => layer !== "defaults");
  if (overridden.length > 0) {
    lines.push("overrides:");
    for (const [path, layer] of overridden.sort((a, b) => a[0].localeCompare(b[0]))) lines.push(`  ${path} ← ${layer}`);
  } else {
    lines.push("overrides: (defaults only)");
  }
  const models = MODEL_ALIASES.map((alias) => `${alias}=${input.config.models[alias] ?? "inherit"}`).join(" ");
  lines.push(`models   ${models}`);
  return lines;
}

export interface DoctorCheck {
  name: string;
  status: "ok" | "warn" | "fail" | "info";
  detail: string;
}

export function formatDoctor(checks: readonly DoctorCheck[], capabilities: CapabilitySummary): string[] {
  const icon: Record<DoctorCheck["status"], string> = { ok: "✓", warn: "!", fail: "✗", info: "·" };
  const lines = ["harness doctor"];
  for (const check of checks) lines.push(`  ${icon[check.status]} ${check.name}: ${check.detail}`);
  lines.push("capabilities:");
  lines.push(`  delegation: ${capabilities.subagents ? "available" : `unavailable — ${capabilities.delegationReason ?? "unknown"}`}`);
  lines.push(`  context-mode: ${capabilities.contextMode ? "available" : "missing (large-output indexing degraded)"}`);
  lines.push(`  pi-lens: ${capabilities.lens ? "available" : "missing (semantic navigation degraded)"}`);
  lines.push(`  mcp: ${capabilities.mcp ? "available" : "missing"}`);
  lines.push(`  web: ${capabilities.web ? "available" : "missing"}`);
  return lines;
}

export function formatHelp(): string[] {
  return [
    "harness commands:",
    "  /harness status                  mode, task, budget, gates, plugins",
    "  /harness doctor                  environment and capability checks",
    "  /harness config                  effective config and where each value came from",
    "  /harness mode <mode>             auto | quick | standard | complex | autonomous",
    "  /harness plan                    show task plan and acceptance criteria",
    "  /harness tools [profile]         list tools, or apply a profile",
    "  /harness pause                   save a checkpoint and pause the task",
    "  /harness resume [taskId]         resume a paused task after re-checking state",
    "  /harness cancel                  cancel the current task",
    "  /harness disable                 disable the harness for this project (restores tools)",
    "  /harness enable                  re-enable the harness",
    "  /harness dirs list               show additional directory grants",
    "  /harness dirs add|revoke <task|session|permanent> <directory>  interactive read/write grants",
    "  /harness approve <action>        record a scoped approval (interactive only)",
    "  /harness help                    this message",
  ];
}

export function formatCheckpointNotice(taskId: string, path: string): string {
  return `harness checkpoint saved for ${taskId} → ${path}`;
}
