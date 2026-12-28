import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isInsidePath, isSensitivePath, normalizePathForCompare, sanitize } from "../core/redact.ts";
import { projectKey, resolveHarnessPaths, writeFileAtomic } from "./config-files.ts";
import { acquireLock } from "./state-store.ts";

function validatePath(value: string): void {
  if (!value || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value) || /^[/\\]{2}|^file:/i.test(value)) {
    throw new Error("invalid or non-local path");
  }
  if (process.platform === "win32") {
    const parts = value.replace(/^[a-z]:(?=[/\\])/i, "").split(/[/\\]/);
    if (parts.some(p => p !== "." && p !== ".." && (/:|[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))) {
      throw new Error("ambiguous Windows path");
    }
  } else if (value.includes("\\") || /^[a-z]:\//i.test(value)) {
    throw new Error("ambiguous path separators");
  }
}

/** Match Pi's local file argument conventions without changing event.input. */
export function localPath(cwd: string, input: string): string {
  let value = input.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  validatePath(value);
  if (process.platform === "win32" && !value.includes("\\")) {
    value = value.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/|$)/i, "$1:/");
  }
  if (/^~(?:[/\\]|$)/.test(value)) value = path.join(os.homedir(), value.slice(1));
  return expandShortNames(path.resolve(cwd, value));
}

/** Windows temp paths often contain 8.3 aliases. Only expand an existing
 * short-name prefix, never silently follow a junction in that prefix. */
export function expandShortNames(absolute: string): string {
  if (process.platform !== "win32" || !/~\d/.test(absolute)) return absolute;
  const parts = absolute.split(path.sep);
  const end = parts.findLastIndex(part => /~\d/.test(part));
  const prefix = parts.slice(0, end + 1).join(path.sep);
  if (!fs.existsSync(prefix)) return absolute;
  if (normalizePathForCompare(fs.realpathSync(prefix)) !== normalizePathForCompare(prefix)) {
    throw new Error("ambiguous short path through a link");
  }
  return path.join(fs.realpathSync.native(prefix), ...parts.slice(end + 1));
}

/** Resolve through the nearest existing ancestor for writes to new files.
 * A dangling link is not a missing file: never walk past one. */
export function physicalPath(absolute: string): string {
  let parent = absolute;
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) {
    const next = path.dirname(parent);
    if (next === parent) throw new Error("cannot resolve filesystem root");
    parent = next;
  }
  const resolved = path.join(fs.realpathSync.native(parent), path.relative(parent, absolute));
  validatePath(resolved);
  return resolved;
}

function validRoot(root: string): boolean {
  validatePath(root);
  return path.isAbsolute(root) && path.resolve(root) === root && path.dirname(root) !== root &&
    !isSensitivePath(root) && sanitize(root) === root;
}

export class DirectoryStore {
  readonly cwd: string;
  readonly protectedDirs: string[];
  private readonly dir: string;
  private readonly file: string;

  constructor(cwd: string, env: Record<string, string | undefined>) {
    this.cwd = path.resolve(cwd);
    const { dataDir, agentDir } = resolveHarnessPaths(cwd, env);
    this.protectedDirs = [dataDir, agentDir].map(expandShortNames);
    this.dir = path.join(dataDir, "directory-grants");
    this.file = path.join(this.dir, `${projectKey(this.cwd)}.json`);
  }

  /** Only grant existing physical directories. Require the user to name a
   * symlink's destination explicitly, so saved entries cannot be redirected. */
  grantRoot(input: string): string {
    const root = localPath(this.cwd, input);
    if (!validRoot(root) || this.protectedDirs.some(dir => isInsidePath(root, dir))) {
      throw new Error("cannot grant a filesystem root, sensitive path or Pi data directory");
    }
    const real = fs.realpathSync.native(root);
    if (!fs.statSync(real).isDirectory() || !validRoot(real) || normalizePathForCompare(real) !== normalizePathForCompare(root)) {
      throw new Error("use an existing directory at its real path");
    }
    return real;
  }

  /** Read on demand so another session's revocation affects the next call. */
  read(): string[] {
    const dir = fs.lstatSync(this.dir, { throwIfNoEntry: false });
    if (!dir) return [];
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error("unsafe directory grant store");
    const stat = fs.lstatSync(this.file, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("unsafe directory grant file");
    const data: unknown = JSON.parse(fs.readFileSync(this.file, "utf8"));
    if (!data || typeof data !== "object" || !("project" in data) || data.project !== fs.realpathSync.native(this.cwd) ||
        !("roots" in data) || !Array.isArray(data.roots) || !data.roots.every((root: unknown) => typeof root === "string" && validRoot(root))) {
      throw new Error("invalid project directory whitelist");
    }
    return data.roots as string[];
  }

  update(root: string, add: boolean): boolean {
    this.read(); // Check the storage boundary before creating the lock.
    const lock = acquireLock({ projectDir: this.dir, lockFile: `${this.file}.lock` });
    try {
      const roots = new Set(this.read());
      if (add === roots.has(root)) return false;
      if (add) roots.add(this.grantRoot(root));
      else roots.delete(root);
      const record = { project: fs.realpathSync.native(this.cwd), roots: [...roots] };
      const safe = JSON.stringify(sanitize(record));
      if (safe !== JSON.stringify(record)) throw new Error("cannot safely persist directory whitelist");
      writeFileAtomic(this.file, `${safe}\n`);
      return true;
    } finally {
      lock.release();
    }
  }
}
