/**
 * Evidence records.
 *
 * A gate only passes when there is evidence attached to it. Evidence is
 * deliberately small and redacted: command line, exit code, a short summary,
 * a timestamp and an optional artifact path. Raw tool output never lands here.
 */

import { redactString, sanitize } from "./redact.ts";

export type EvidenceKind =
  | "test"
  | "lint"
  | "typecheck"
  | "build"
  | "review"
  | "secret-scan"
  | "scope-check"
  | "requirement"
  | "manual"
  | "doc";

export interface EvidenceRecord {
  id: string;
  kind: EvidenceKind;
  /** Tool or command that produced the evidence, e.g. "bash" or "reviewer". */
  source: string;
  /** Command line (redacted) when applicable. */
  command?: string;
  exitCode?: number;
  /** Short, redacted summary (<= 500 chars). */
  summary: string;
  /** Workspace-relative artifact path, when a report file exists. */
  artifact?: string;
  at: string;
  taskId?: string;
  /** Acceptance criterion or gate id this evidence supports. */
  supports?: string[];
}

const MAX_SUMMARY = 500;

export function makeEvidence(input: {
  kind: EvidenceKind;
  source: string;
  command?: string;
  exitCode?: number;
  summary: string;
  artifact?: string;
  taskId?: string;
  supports?: string[];
  now?: Date;
  id?: string;
}): EvidenceRecord {
  const summary = redactString(input.summary).slice(0, MAX_SUMMARY);
  const record: EvidenceRecord = {
    id: input.id ?? `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind: input.kind,
    source: redactString(input.source).slice(0, 120),
    summary,
    at: (input.now ?? new Date()).toISOString(),
  };
  if (input.command !== undefined) record.command = redactString(input.command).slice(0, 400);
  if (input.exitCode !== undefined) record.exitCode = input.exitCode;
  if (input.artifact !== undefined) record.artifact = redactString(input.artifact).slice(0, 300);
  if (input.taskId !== undefined) record.taskId = input.taskId;
  if (input.supports !== undefined) record.supports = [...input.supports];
  return record;
}

/** Structural validation for records loaded from disk. */
export function isValidEvidence(value: unknown): value is EvidenceRecord {
  const json = sanitize(value);
  if (json === null || typeof json !== "object" || Array.isArray(json)) return false;
  const obj = json as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    typeof obj.kind === "string" &&
    typeof obj.summary === "string" &&
    typeof obj.at === "string" &&
    typeof obj.source === "string"
  );
}

/** A test/lint/build evidence passes when its exit code is zero. */
export function evidencePassed(record: EvidenceRecord): boolean {
  if (record.kind === "review" || record.kind === "manual" || record.kind === "secret-scan") {
    return record.exitCode === undefined || record.exitCode === 0;
  }
  return record.exitCode === 0;
}
