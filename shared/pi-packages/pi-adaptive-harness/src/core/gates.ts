/**
 * Quality gates.
 *
 * A gate is a named acceptance check with an explicit status. Gates are only
 * satisfied by evidence; nothing here invents a pass. `not_run` and
 * `not_applicable` are first-class outcomes so the final report can be honest.
 */

import type { HarnessConfig } from "./config.ts";
import type { EvidenceRecord } from "./evidence.ts";
import { evidencePassed } from "./evidence.ts";
import type { AcceptanceCriterion } from "./state.ts";

export type GateId =
  | "requirement_mapping"
  | "scope_check"
  | "tests"
  | "lint"
  | "typecheck"
  | "build"
  | "review"
  | "secret_scan"
  | "docs"
  | "risks";

export type GateStatus = "pass" | "fail" | "not_run" | "not_applicable";

export interface GateResult {
  id: GateId;
  title: string;
  status: GateStatus;
  /** A required gate that is not `pass` blocks completion. */
  required: boolean;
  evidenceIds: string[];
  detail: string;
}

export interface ReviewFinding {
  id: string;
  severity: "high" | "medium" | "low";
  message: string;
  resolved: boolean;
  path?: string;
  line?: number;
}

export interface DetectedCommands {
  tests?: string;
  lint?: string;
  typecheck?: string;
  build?: string;
  /** Files that make up the change under verification. */
  changedFiles?: string[];
  /** Whether the project looks like it has documentation to update. */
  hasDocs?: boolean;
}

export interface GateContext {
  mode: "quick" | "standard" | "complex" | "autonomous";
  config: HarnessConfig;
  evidence: readonly EvidenceRecord[];
  criteria: readonly AcceptanceCriterion[];
  detected: DetectedCommands;
  reviewFindings?: readonly ReviewFinding[];
  /** Result of the harness' own scope check (runtime computes it). */
  scopeViolations?: readonly string[];
  /** Result of the harness' own secret scan (runtime computes it). */
  secretFindings?: readonly string[];
  /** True when the runtime actually scanned at least one changed file. */
  secretScanRan?: boolean;
  /** Number of files the scan read, for an honest detail line. */
  secretScanFiles?: number;
}

export interface GateEvaluation {
  decision: "pass" | "fail" | "blocked";
  gates: GateResult[];
  blockers: string[];
  summary: string;
}

function evidenceFor(evidence: readonly EvidenceRecord[], kinds: readonly EvidenceRecord["kind"][]): EvidenceRecord[] {
  return evidence.filter((e) => kinds.includes(e.kind));
}

function commandGate(
  id: GateId,
  title: string,
  kinds: readonly EvidenceRecord["kind"][],
  command: string | undefined,
  evidence: readonly EvidenceRecord[],
  required: boolean,
): GateResult {
  if (!command) {
    return { id, title, status: "not_applicable", required: false, evidenceIds: [], detail: "no command detected" };
  }
  const relevant = evidenceFor(evidence, kinds);
  if (relevant.length === 0) {
    return {
      id,
      title,
      status: "not_run",
      required,
      evidenceIds: [],
      detail: `detected "${command}" but no evidence recorded`,
    };
  }
  const failed = relevant.filter((e) => !evidencePassed(e));
  if (failed.length > 0) {
    return {
      id,
      title,
      status: "fail",
      required,
      evidenceIds: failed.map((e) => e.id),
      detail: `${failed.length} of ${relevant.length} run(s) failed`,
    };
  }
  return {
    id,
    title,
    status: "pass",
    required,
    evidenceIds: relevant.map((e) => e.id),
    detail: `${relevant.length} run(s) passed`,
  };
}

export function evaluateGates(ctx: GateContext): GateEvaluation {
  const { config, mode, detected, evidence } = ctx;
  const gates: GateResult[] = [];
  const complex = mode === "complex" || mode === "autonomous";

  // 1. Requirement mapping: every criterion needs at least one evidence link,
  //    unless the harness runs in a mode that does not require evidence.
  const unmapped = ctx.criteria.filter((c) => c.evidenceIds.length === 0 && c.status !== "not_applicable");
  gates.push({
    id: "requirement_mapping",
    title: "Requirement mapping",
    status: ctx.criteria.length === 0 ? "fail" : unmapped.length > 0 ? (config.verification.requireEvidence ? "fail" : "not_run") : "pass",
    required: config.verification.requireEvidence,
    evidenceIds: ctx.criteria.flatMap((c) => c.evidenceIds),
    detail:
      ctx.criteria.length === 0
        ? "no acceptance criteria defined"
        : unmapped.length > 0
          ? `${unmapped.map((c) => c.id).join(", ")} lack evidence`
          : "all criteria mapped",
  });

  // 2. Scope check (computed by the runtime from git status / changed files).
  const violations = ctx.scopeViolations ?? [];
  gates.push({
    id: "scope_check",
    title: "Change scope",
    status: violations.length === 0 ? "pass" : "fail",
    required: true,
    evidenceIds: [],
    detail: violations.length === 0 ? "no out-of-scope changes" : `out of scope: ${violations.slice(0, 5).join(", ")}`,
  });

  // 3-6. Detected commands.
  gates.push(commandGate("tests", "Tests", ["test"], detected.tests, evidence, true));
  gates.push(commandGate("lint", "Lint", ["lint"], detected.lint, evidence, false));
  gates.push(commandGate("typecheck", "Typecheck", ["typecheck"], detected.typecheck, evidence, false));
  gates.push(commandGate("build", "Build", ["build"], detected.build, evidence, false));

  // 7. Review: required for complex work, optional otherwise.
  const reviewEvidence = evidenceFor(evidence, ["review"]);
  const findings = ctx.reviewFindings ?? [];
  const unresolvedHigh = findings.filter((f) => f.severity === "high" && !f.resolved);
  const reviewRequired = complex && config.verification.requireReviewForComplex;
  let reviewStatus: GateStatus;
  if (!reviewRequired && reviewEvidence.length === 0 && findings.length === 0) reviewStatus = "not_applicable";
  else if (unresolvedHigh.length > 0 && config.verification.failOnUnresolvedHighSeverity) reviewStatus = "fail";
  else if (reviewEvidence.length === 0) reviewStatus = "not_run";
  else if (reviewEvidence.some((e) => !evidencePassed(e))) reviewStatus = "fail";
  else reviewStatus = "pass";
  gates.push({
    id: "review",
    title: "Independent review",
    status: reviewStatus,
    required: reviewRequired,
    evidenceIds: reviewEvidence.map((e) => e.id),
    detail:
      unresolvedHigh.length > 0
        ? `${unresolvedHigh.length} unresolved high-severity finding(s)`
        : reviewEvidence.length > 0
          ? `${reviewEvidence.length} review record(s)`
          : "no review recorded",
  });

  // 8. Secret scan: runtime scans changed files; findings always block.
  const secretFindings = ctx.secretFindings ?? [];
  const scanEvidence = evidenceFor(evidence, ["secret-scan"]);
  const scanRan = (ctx.secretScanRan ?? false) || scanEvidence.length > 0;
  const scannedFiles = ctx.secretScanFiles ?? 0;
  gates.push({
    id: "secret_scan",
    title: "Secret scan",
    status: secretFindings.length > 0 ? "fail" : scanRan ? "pass" : "not_run",
    required: secretFindings.length > 0 || complex,
    evidenceIds: scanEvidence.map((e) => e.id),
    detail:
      secretFindings.length > 0
        ? `${secretFindings.length} potential secret(s): ${secretFindings.slice(0, 3).join(", ")}`
        : scanRan
          ? `scanned ${scannedFiles} changed file(s), no findings`
          : "scan not run",
  });

  // 9. Docs: only meaningful when the change touched documented surface.
  const docEvidence = evidenceFor(evidence, ["doc"]);
  const docsRequired = Boolean(detected.hasDocs) && complex;
  gates.push({
    id: "docs",
    title: "Documentation",
    status: docEvidence.length > 0 ? "pass" : docsRequired ? "not_run" : "not_applicable",
    required: docsRequired,
    evidenceIds: docEvidence.map((e) => e.id),
    detail: docEvidence.length > 0 ? "documentation updated" : docsRequired ? "docs update expected" : "not required",
  });

  // 10. Risks: any high finding that is not transformed into a tracked risk fails.
  gates.push({
    id: "risks",
    title: "Residual risks",
    status: unresolvedHigh.length > 0 ? "fail" : "pass",
    required: false,
    evidenceIds: [],
    detail: unresolvedHigh.length > 0 ? `${unresolvedHigh.length} high-severity risk(s) open` : "no open high-severity risks",
  });

  const blockers = gates
    .filter((g) => g.required && (g.status === "fail" || (g.status === "not_run" && config.verification.requireEvidence)))
    .map((g) => `${g.id}: ${g.detail}`);
  const failedOptional = gates.filter((g) => !g.required && g.status === "fail").map((g) => `${g.id}: ${g.detail}`);
  const allBlockers = [...blockers, ...failedOptional.filter((b) => b.startsWith("secret_scan") || b.startsWith("risks"))];

  const decision: GateEvaluation["decision"] =
    allBlockers.length > 0 ? (complex ? "blocked" : "fail") : "pass";

  const counts = gates.reduce<Record<GateStatus, number>>(
    (acc, g) => ({ ...acc, [g.status]: acc[g.status] + 1 }),
    { pass: 0, fail: 0, not_run: 0, not_applicable: 0 },
  );
  const summary = `${counts.pass} pass · ${counts.fail} fail · ${counts.not_run} not_run · ${counts.not_applicable} n/a`;

  return { decision, gates, blockers: allBlockers, summary };
}

/** Render a compact markdown table for `/harness plan` and the final report. */
export function renderGateTable(gates: readonly GateResult[]): string {
  const lines = ["| gate | status | required | detail |", "| --- | --- | --- | --- |"];
  for (const gate of gates) {
    const detail = gate.detail.replace(/\|/g, "\\|");
    lines.push(`| ${gate.id} | ${gate.status} | ${gate.required ? "yes" : "no"} | ${detail} |`);
  }
  return lines.join("\n");
}

/**
 * Decide the next action from a gate evaluation and the repair budget.
 * Never returns "retry forever": the caller must pass the remaining budget.
 */
export function nextActionAfterGates(
  evaluation: GateEvaluation,
  repairRemaining: number,
): { action: "complete" | "repair" | "report" | "stop"; reason: string } {
  if (evaluation.decision === "pass") return { action: "complete", reason: "all required gates pass" };
  if (evaluation.decision === "fail" && repairRemaining <= 0) {
    return { action: "stop", reason: "gates failed and repair budget is exhausted" };
  }
  if (evaluation.decision === "fail") return { action: "repair", reason: evaluation.blockers.join("; ") };
  return { action: "report", reason: evaluation.blockers.join("; ") };
}
