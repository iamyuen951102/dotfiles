/**
 * Context engineering: checkpoints and compaction advice.
 *
 * We never replace Pi's compaction. We record a short checkpoint *before* a
 * compaction so the task can be resumed, and we surface a suggestion when the
 * context crosses a ratio. When Pi reports no token usage, the ratio is
 * unknown — we say so instead of guessing.
 */

import type { HarnessConfig } from "./config.ts";
import type { BudgetStatus } from "./budget.ts";
import type { TaskRecord } from "./state.ts";

export interface Checkpoint {
  schemaVersion: number;
  taskId: string;
  createdAt: string;
  cwd: string;
  objective: string;
  mode: string;
  status: string;
  completedSteps: string[];
  pendingSteps: string[];
  acceptance: { id: string; description: string; status: string }[];
  decisions: string[];
  evidence: { id: string; kind: string; summary: string }[];
  failures: string[];
  uncommittedFiles: string[];
  budget: { counter: string; used: number; limit: number }[];
  baseCommit?: string;
  next: string;
}

export interface ContextRatio {
  /** 0..1, or null when Pi does not report token usage. */
  ratio: number | null;
  tokens: number | null;
  contextWindow: number | null;
}

export function contextRatio(usage: { tokens: number | null; contextWindow: number; percent: number | null } | undefined): ContextRatio {
  if (!usage) return { ratio: null, tokens: null, contextWindow: null };
  if (usage.percent !== null && Number.isFinite(usage.percent)) {
    return { ratio: Math.max(0, Math.min(1, usage.percent / 100)), tokens: usage.tokens, contextWindow: usage.contextWindow };
  }
  if (usage.tokens !== null && usage.contextWindow > 0) {
    return { ratio: Math.max(0, Math.min(1, usage.tokens / usage.contextWindow)), tokens: usage.tokens, contextWindow: usage.contextWindow };
  }
  return { ratio: null, tokens: usage.tokens, contextWindow: usage.contextWindow };
}

export interface ContextAdvice {
  stage: "ok" | "checkpoint" | "recommend-compaction" | "unknown";
  message: string;
}

export function adviseContext(ratio: ContextRatio, config: HarnessConfig): ContextAdvice {
  if (ratio.ratio === null) {
    return { stage: "unknown", message: "context usage unknown (Pi reports no token usage yet)" };
  }
  if (ratio.ratio >= config.context.recommendCompactionAtRatio) {
    return {
      stage: "recommend-compaction",
      message: `context ${(ratio.ratio * 100).toFixed(0)}% — consider /compact or let Pi compact at its threshold`,
    };
  }
  if (ratio.ratio >= config.context.checkpointAtRatio) {
    return {
      stage: "checkpoint",
      message: `context ${(ratio.ratio * 100).toFixed(0)}% — task checkpoint recommended`,
    };
  }
  return { stage: "ok", message: `context ${(ratio.ratio * 100).toFixed(0)}%` };
}

export interface BuildCheckpointInput {
  task: TaskRecord;
  budget: readonly BudgetStatus[];
  uncommittedFiles?: readonly string[];
  decisions?: readonly string[];
  failures?: readonly string[];
  next?: string;
  now?: Date;
}

export function buildCheckpoint(input: BuildCheckpointInput): Checkpoint {
  const { task } = input;
  const now = input.now ?? new Date();
  const checkpoint: Checkpoint = {
    schemaVersion: 1,
    taskId: task.taskId,
    createdAt: now.toISOString(),
    cwd: task.cwd,
    objective: task.objective,
    mode: task.mode,
    status: task.status,
    completedSteps: task.steps.filter((s) => s.status === "done").map((s) => s.id),
    pendingSteps: task.steps.filter((s) => s.status !== "done" && s.status !== "skipped").map((s) => s.id),
    acceptance: task.acceptanceCriteria.map((c) => ({ id: c.id, description: c.description, status: c.status })),
    decisions: [...(input.decisions ?? [])].slice(0, 20),
    evidence: task.evidence.slice(-20).map((e) => ({ id: e.id, kind: e.kind, summary: e.summary })),
    failures: [...(input.failures ?? [])].slice(0, 10),
    uncommittedFiles: [...(input.uncommittedFiles ?? [])].slice(0, 50),
    budget: input.budget.map((b) => ({ counter: b.counter, used: b.used, limit: b.limit })),
    next: input.next ?? "resume from the first pending step",
  };
  if (task.baseCommit !== undefined) checkpoint.baseCommit = task.baseCommit;
  return checkpoint;
}

/** Compact markdown rendering, injected back after a compaction. */
export function renderCheckpoint(checkpoint: Checkpoint): string {
  const lines = [
    `### Harness checkpoint — ${checkpoint.taskId}`,
    `- objective: ${checkpoint.objective}`,
    `- mode/status: ${checkpoint.mode} / ${checkpoint.status}`,
    `- done: ${checkpoint.completedSteps.join(", ") || "(none)"}`,
    `- pending: ${checkpoint.pendingSteps.join(", ") || "(none)"}`,
    `- acceptance: ${checkpoint.acceptance.map((a) => `${a.id}=${a.status}`).join(", ") || "(none)"}`,
    `- budget: ${checkpoint.budget.map((b) => `${b.counter} ${b.used}/${b.limit}`).join(" · ")}`,
  ];
  if (checkpoint.decisions.length > 0) lines.push(`- decisions: ${checkpoint.decisions.join(" | ")}`);
  if (checkpoint.failures.length > 0) lines.push(`- failures: ${checkpoint.failures.join(" | ")}`);
  if (checkpoint.uncommittedFiles.length > 0) {
    lines.push(`- uncommitted: ${checkpoint.uncommittedFiles.slice(0, 10).join(", ")}`);
  }
  lines.push(`- next: ${checkpoint.next}`);
  return lines.join("\n");
}

/** Parse a checkpoint written by `renderCheckpoint` (best effort, never throws). */
export function parseCheckpoint(markdown: string): Partial<Checkpoint> | undefined {
  const taskId = /^### Harness checkpoint — (\S+)/m.exec(markdown)?.[1];
  if (!taskId) return undefined;
  const objective = /^- objective: (.*)$/m.exec(markdown)?.[1];
  const next = /^- next: (.*)$/m.exec(markdown)?.[1];
  return { taskId, objective, next };
}

/**
 * Compaction guard: a checkpoint must exist before the context that describes
 * the task is lost. Returns whether the caller should write one.
 */
export function shouldWriteCheckpointBeforeCompaction(task: TaskRecord | undefined): boolean {
  if (!task) return false;
  if (task.status === "completed" || task.status === "cancelled" || task.status === "failed") return false;
  return true;
}
