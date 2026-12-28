/**
 * Budget accounting.
 *
 * Step / repair / review / delegation budgets are hard: the harness refuses to
 * start more work when they are exhausted. Wall-clock time is a soft limit:
 * Pi's API cannot hard-interrupt a model call from here, so we only surface it
 * and stop *scheduling new* work. This module never claims a hard time limit.
 */

import type { HarnessLimits } from "./config.ts";

export interface BudgetUsage {
  steps: number;
  repairAttempts: number;
  reviewAttempts: number;
  milestones: number;
  delegations: number;
  /** ISO timestamp of the first step, used for the soft wall-clock limit. */
  startedAt?: string;
}

export type BudgetCounter = "steps" | "repairAttempts" | "reviewAttempts" | "milestones" | "delegations";

export interface BudgetStatus {
  counter: BudgetCounter | "wallTime";
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
  /** True when the limit cannot be enforced by the harness (time-based). */
  soft: boolean;
}

export interface BudgetEvaluation {
  statuses: BudgetStatus[];
  /** Counters that block new work (hard limits). */
  exhausted: BudgetCounter[];
  /** Limits that are advisory only. */
  softExhausted: ("wallTime")[];
  ok: boolean;
}

export const EMPTY_USAGE: BudgetUsage = {
  steps: 0,
  repairAttempts: 0,
  reviewAttempts: 0,
  milestones: 0,
  delegations: 0,
};

const LIMIT_FOR = {
  steps: "maxSteps",
  repairAttempts: "maxRepairAttempts",
  reviewAttempts: "maxReviewAttempts",
  milestones: "maxMilestones",
  delegations: "maxParallelAgents",
} as const satisfies Record<BudgetCounter, keyof HarnessLimits>;

function elapsedMinutes(usage: BudgetUsage, now: Date): number {
  if (!usage.startedAt) return 0;
  const start = Date.parse(usage.startedAt);
  if (Number.isNaN(start)) return 0;
  return Math.max(0, (now.getTime() - start) / 60000);
}

export function evaluateBudget(
  usage: BudgetUsage,
  limits: HarnessLimits,
  now: Date = new Date(),
): BudgetEvaluation {
  const statuses: BudgetStatus[] = [];
  const exhausted: BudgetCounter[] = [];

  for (const counter of Object.keys(LIMIT_FOR) as BudgetCounter[]) {
    const limit = limits[LIMIT_FOR[counter]];
    const used = usage[counter] ?? 0;
    const isExhausted = used >= limit;
    if (isExhausted) exhausted.push(counter);
    statuses.push({ counter, used, limit, remaining: Math.max(0, limit - used), exhausted: isExhausted, soft: false });
  }

  const minutes = elapsedMinutes(usage, now);
  const softExhausted: ("wallTime")[] = minutes >= limits.maxWallTimeMinutes ? ["wallTime"] : [];
  statuses.push({
    counter: "wallTime",
    used: Math.round(minutes),
    limit: limits.maxWallTimeMinutes,
    remaining: Math.max(0, Math.round(limits.maxWallTimeMinutes - minutes)),
    exhausted: softExhausted.length > 0,
    soft: true,
  });

  return { statuses, exhausted, softExhausted, ok: exhausted.length === 0 };
}

/** Return a new usage object with one counter incremented. */
export function consume(usage: BudgetUsage, counter: BudgetCounter, now: Date = new Date()): BudgetUsage {
  const next: BudgetUsage = { ...usage, [counter]: (usage[counter] ?? 0) + 1 };
  if (!next.startedAt) next.startedAt = now.toISOString();
  return next;
}

/** Human readable one-liner for `/harness status`. */
export function budgetSummary(statuses: readonly BudgetStatus[]): string {
  return statuses
    .map((s) => `${s.counter} ${s.used}/${s.limit}${s.soft ? " (soft)" : ""}`)
    .join(" · ");
}

/**
 * Suggest the next action once a budget is exhausted.
 * Repair budget exhaustion is terminal for the current task: report, don't loop.
 */
export function exhaustedAction(
  evaluation: BudgetEvaluation,
): { action: "stop" | "continue"; reason: string } {
  if (evaluation.exhausted.includes("steps")) {
    return { action: "stop", reason: "step budget exhausted" };
  }
  if (evaluation.exhausted.includes("repairAttempts")) {
    return { action: "stop", reason: "repair budget exhausted" };
  }
  if (evaluation.exhausted.includes("reviewAttempts")) {
    return { action: "stop", reason: "review budget exhausted" };
  }
  if (evaluation.exhausted.includes("milestones")) {
    return { action: "stop", reason: "milestone budget exhausted" };
  }
  if (evaluation.exhausted.includes("delegations")) {
    return { action: "stop", reason: "concurrent delegation limit reached" };
  }
  if (evaluation.softExhausted.length > 0) {
    return { action: "stop", reason: "wall-clock soft limit reached; not scheduling new work" };
  }
  return { action: "continue", reason: "within budget" };
}
