/**
 * Brief construction: the *only* text this harness injects into the model
 * context. It is deliberately short — current objective, current step,
 * acceptance criteria, budgets — because injected text is expensive and can
 * crowd out the actual task.
 */

import type { HarnessConfig } from "../core/config.ts";
import type { ContextAdvice } from "../core/checkpoint.ts";
import type { GateResult } from "../core/gates.ts";
import type { RouteDecision } from "../core/router.ts";
import type { TaskRecord } from "../core/state.ts";

export const BRIEF_CUSTOM_TYPE = "adaptive-harness-brief";

export interface BriefInput {
  task: TaskRecord;
  route: RouteDecision;
  config: HarnessConfig;
  gates?: readonly GateResult[];
  contextAdvice?: ContextAdvice;
}

const MAX_BRIEF_CHARS = 1600;

export function buildBrief(input: BriefInput): string {
  const { task, route, config } = input;
  const lines: string[] = [];
  const nextStep = task.steps.find((step) => step.status === "pending" || step.status === "running");

  lines.push(`[harness] task ${task.taskId} · mode ${task.mode} · risk ${route.risk} · status ${task.status}`);
  lines.push(`objective: ${task.objective.slice(0, 300)}`);

  if (route.mode === "quick") {
    lines.push("this is a quick task: answer or make the minimal change, then state what you verified.");
  } else if (nextStep) {
    lines.push(`current step: ${nextStep.id} (${nextStep.role}) — ${nextStep.title}`);
  }

  const criteria = task.acceptanceCriteria.slice(0, 4);
  if (criteria.length > 0) {
    lines.push(`acceptance: ${criteria.map((c) => `${c.id}[${c.status}] ${c.description.slice(0, 120)}`).join(" | ")}`);
  }

  lines.push(
    `budget: steps ${task.usage.steps}/${config.limits.maxSteps} · repair ${task.usage.repairAttempts}/${config.limits.maxRepairAttempts} · review ${task.usage.reviewAttempts}/${config.limits.maxReviewAttempts}`,
  );

  if (input.gates && input.gates.length > 0) {
    const failing = input.gates.filter((g) => g.status === "fail" || g.status === "not_run");
    if (failing.length > 0) {
      lines.push(`gates needing attention: ${failing.map((g) => `${g.id}=${g.status}`).join(", ")}`);
    }
  }

  if (input.contextAdvice && input.contextAdvice.stage !== "ok" && input.contextAdvice.stage !== "unknown") {
    lines.push(`context: ${input.contextAdvice.message}`);
  }

  if (route.degraded.length > 0) {
    lines.push(`degraded: ${route.degraded.join("; ")}`);
  }

  lines.push(
    "rules: do not mark the task complete yourself; provide command output as evidence; ask before destructive, remote or cross-provider actions.",
  );

  const text = lines.join("\n");
  return text.length > MAX_BRIEF_CHARS ? `${text.slice(0, MAX_BRIEF_CHARS)}…` : text;
}

/** Plan skeleton per mode. Kept explicit so the plan is auditable. */
export function planStepsForMode(mode: TaskRecord["mode"]): { title: string; role: string; dependsOn?: number[] }[] {
  switch (mode) {
    case "quick":
      return [];
    case "standard":
      return [
        { title: "Inspect the relevant code and constraints", role: "developer" },
        { title: "Implement the change", role: "developer" },
        { title: "Run the project's verification commands", role: "tester", dependsOn: [1] },
      ];
    case "complex":
      return [
        { title: "Discover the affected modules and dependencies", role: "scout" },
        { title: "Plan the change and its acceptance criteria", role: "planner", dependsOn: [0] },
        { title: "Implement module changes", role: "developer", dependsOn: [1] },
        { title: "Integrate and resolve conflicts", role: "developer", dependsOn: [2] },
        { title: "Run verification gates", role: "tester", dependsOn: [3] },
        { title: "Independent review", role: "reviewer", dependsOn: [4] },
      ];
    case "autonomous":
      return [
        { title: "Define milestones and stop conditions", role: "planner" },
        { title: "Execute milestone 1", role: "developer", dependsOn: [0] },
        { title: "Checkpoint and replan", role: "planner", dependsOn: [1] },
        { title: "Execute remaining milestones", role: "developer", dependsOn: [2] },
        { title: "Final verification and report", role: "tester", dependsOn: [3] },
      ];
    default:
      // Exhaustive over TaskRecord["mode"]; kept for defensive completeness.
      return [];
  }
}
