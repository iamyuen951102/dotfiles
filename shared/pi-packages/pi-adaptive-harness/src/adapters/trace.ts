/**
 * Local, redacted NDJSON traces.
 *
 * Trace files never leave the machine (`telemetry.localOnly` is mandatory), and
 * every record goes through `sanitize()` first. Prompts and tool output are only
 * included when the user explicitly opts in.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { resolveHarnessPaths, projectKey, ensureDir } from "./config-files.ts";
import { sanitizeToJson } from "../core/redact.ts";
import type { HarnessConfig } from "../core/config.ts";

export type TraceKind =
  | "session"
  | "route"
  | "task"
  | "gate"
  | "budget"
  | "policy"
  | "tool"
  | "delegation"
  | "checkpoint"
  | "error";

export interface TraceEvent {
  kind: TraceKind;
  message: string;
  data?: Record<string, unknown>;
}

const MAX_TRACE_BYTES = 5 * 1024 * 1024;

export class TraceWriter {
  private readonly dir: string;
  private readonly file: string;
  private readonly config: HarnessConfig;
  private disabled = false;

  constructor(cwd: string, config: HarnessConfig, env: Record<string, string | undefined> = process.env, now: Date = new Date()) {
    const paths = resolveHarnessPaths(cwd, env);
    this.dir = paths.traceDir;
    const day = now.toISOString().slice(0, 10);
    this.file = path.join(this.dir, `${day}-${projectKey(cwd)}.ndjson`);
    this.config = config;
    try {
      ensureDir(this.dir);
    } catch {
      this.disabled = true;
    }
  }

  get path(): string {
    return this.file;
  }

  write(event: TraceEvent, now: Date = new Date()): void {
    if (this.disabled) return;
    const record = {
      at: now.toISOString(),
      kind: event.kind,
      message: event.message,
      data: event.data ?? {},
    };
    try {
      if (fs.existsSync(this.file) && fs.statSync(this.file).size > MAX_TRACE_BYTES) {
        fs.renameSync(this.file, `${this.file}.1`);
      }
      fs.appendFileSync(this.file, `${sanitizeToJson(record)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Tracing must never break a session.
      this.disabled = true;
    }
  }

  /** Delete trace files older than the configured retention. */
  cleanup(now: Date = new Date()): number {
    if (this.disabled || !fs.existsSync(this.dir)) return 0;
    const cutoff = now.getTime() - this.config.telemetry.retentionDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const name of fs.readdirSync(this.dir)) {
      const file = path.join(this.dir, name);
      try {
        if (fs.statSync(file).mtimeMs < cutoff) {
          fs.rmSync(file, { force: true });
          removed += 1;
        }
      } catch {
        // ignore
      }
    }
    return removed;
  }

  /** Prompt text is opt-in only. */
  maybePrompt(prompt: string): string | undefined {
    return this.config.telemetry.includePrompts ? prompt : undefined;
  }
}
