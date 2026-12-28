/**
 * Task state persistence.
 *
 * One writer per project. Writes are atomic (temp file + rename), stale locks
 * are detected by PID + age, and corrupt records are quarantined instead of
 * being trusted. Nothing here stores prompts, tool output, or credentials.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { resolveHarnessPaths, projectKey, ensureDir, writeFileAtomic } from "./config-files.ts";
import { validateTaskRecord, type TaskRecord } from "../core/state.ts";
import { sanitize } from "../core/redact.ts";

export interface StorePaths {
  projectDir: string;
  lockFile: string;
}

export function storePaths(cwd: string, env: Record<string, string | undefined> = process.env): StorePaths {
  const paths = resolveHarnessPaths(cwd, env);
  const projectDir = path.join(paths.stateDir, projectKey(cwd));
  return { projectDir, lockFile: path.join(projectDir, ".lock") };
}

interface LockInfo {
  pid: number;
  startedAt: string;
  token: string;
}

const STALE_LOCK_MS = 10 * 60 * 1000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists but is owned by someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLock(file: string): LockInfo | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object") return undefined;
    const record = parsed as Record<string, unknown>;
    if (typeof record.pid !== "number" || typeof record.startedAt !== "string" || typeof record.token !== "string") {
      return undefined;
    }
    return { pid: record.pid, startedAt: record.startedAt, token: record.token };
  } catch {
    return undefined;
  }
}

export class LockError extends Error {
  readonly holder: LockInfo | undefined;
  constructor(message: string, holder?: LockInfo) {
    super(message);
    this.name = "LockError";
    this.holder = holder;
  }
}

export interface LockHandle {
  release(): void;
}

export function acquireLock(paths: StorePaths, now: Date = new Date()): LockHandle {
  ensureDir(paths.projectDir);
  const token = `${process.pid}-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const payload: LockInfo = { pid: process.pid, startedAt: now.toISOString(), token };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(paths.lockFile, JSON.stringify(payload), { flag: "wx", encoding: "utf8", mode: 0o600 });
      return {
        release: () => {
          const current = readLock(paths.lockFile);
          if (current?.token === token) {
            try {
              fs.rmSync(paths.lockFile, { force: true });
            } catch {
              // best effort
            }
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = readLock(paths.lockFile);
      const ageMs = holder ? now.getTime() - Date.parse(holder.startedAt) : Number.POSITIVE_INFINITY;
      const stale = !holder || !isProcessAlive(holder.pid) || !Number.isFinite(ageMs) || ageMs > STALE_LOCK_MS;
      if (!stale) {
        throw new LockError(
          `another harness instance (pid ${holder.pid}) holds the task lock since ${holder.startedAt}`,
          holder,
        );
      }
      try {
        fs.rmSync(paths.lockFile, { force: true });
      } catch {
        // Someone else removed it first; retry.
      }
    }
  }
  throw new LockError("could not acquire the task lock");
}

export interface LoadedTask {
  record: TaskRecord;
  file: string;
}

export class TaskStore {
  readonly paths: StorePaths;

  constructor(cwd: string, env: Record<string, string | undefined> = process.env) {
    this.paths = storePaths(cwd, env);
  }

  private fileFor(taskId: string): string {
    const safe = taskId.replace(/[^A-Za-z0-9._-]/g, "_");
    return path.join(this.paths.projectDir, `${safe}.json`);
  }

  list(): LoadedTask[] {
    if (!fs.existsSync(this.paths.projectDir)) return [];
    const entries = fs.readdirSync(this.paths.projectDir, { withFileTypes: true });
    const tasks: LoadedTask[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const file = path.join(this.paths.projectDir, entry.name);
      const loaded = this.read(file);
      if (loaded) tasks.push(loaded);
    }
    return tasks.sort((a, b) => b.record.updatedAt.localeCompare(a.record.updatedAt));
  }

  private read(file: string): LoadedTask | undefined {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      // Unparseable file: never trust it, never delete it silently.
      this.quarantine(file);
      return undefined;
    }
    const validation = validateTaskRecord(raw);
    if (!validation.ok) {
      this.quarantine(file);
      return undefined;
    }
    return { record: raw as TaskRecord, file };
  }

  private quarantine(file: string): void {
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now().toString(36)}`);
    } catch {
      // ignore: the caller still reports the record as unreadable
    }
  }

  load(taskId: string): LoadedTask | undefined {
    const file = this.fileFor(taskId);
    if (!fs.existsSync(file)) return undefined;
    return this.read(file);
  }

  latest(): LoadedTask | undefined {
    return this.list()[0];
  }

  /** The newest task that is not in a terminal state. */
  latestActive(): LoadedTask | undefined {
    return this.list().find((t) => !["completed", "failed", "cancelled"].includes(t.record.status));
  }

  save(record: TaskRecord, now: Date = new Date()): string {
    ensureDir(this.paths.projectDir);
    const file = this.fileFor(record.taskId);
    const safe = sanitize({ ...record, updatedAt: now.toISOString() });
    writeFileAtomic(file, `${JSON.stringify(safe, null, 1)}\n`);
    return file;
  }

  /** Save only while holding the project lock. */
  saveLocked(record: TaskRecord, now: Date = new Date()): string {
    const lock = acquireLock(this.paths, now);
    try {
      return this.save(record, now);
    } finally {
      lock.release();
    }
  }

  remove(taskId: string): boolean {
    const file = this.fileFor(taskId);
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file, { force: true });
    return true;
  }
}
