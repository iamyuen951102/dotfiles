import * as path from "node:path";
import { DirectoryStore, expandShortNames, localPath, physicalPath } from "../adapters/directory-grants.ts";
import type { PiContextLike } from "../adapters/pi-types.ts";
import { evaluateToolCall, policyTarget, type PolicyContext, type PolicyDecision, type ToolCallDescriptor } from "../core/policy.ts";
import { isInsidePath, isSensitivePath, normalizePathForCompare } from "../core/redact.ts";
import { isTerminal, type TaskRecord } from "../core/state.ts";

type Scope = "task" | "session" | "permanent";

const usage = "/harness dirs list | add <task|session|permanent> <directory> | revoke <task|session|permanent> <directory>";

/** One instance per session. Grants are not copied into tasks, approvals or briefs. */
export class DirectoryAccess {
  private readonly task = new Set<string>();
  private readonly session = new Set<string>();
  private readonly store: DirectoryStore;
  private taskId?: string;
  private closed = false;

  constructor(cwd: string, env: Record<string, string | undefined>) {
    this.store = new DirectoryStore(cwd, env);
  }

  syncTask(record?: TaskRecord): void {
    const id = record && !isTerminal(record.status) ? record.taskId : undefined;
    if (id !== this.taskId) this.task.clear();
    this.taskId = id;
  }

  close(): void {
    this.closed = true;
    this.syncTask();
    this.session.clear();
  }

  private roots(scope: Scope): string[] {
    return scope === "permanent" ? this.store.read() : [...this[scope]];
  }

  private list(): string {
    const lines = ["Directory grants (additional roots only):"];
    for (const scope of ["task", "session", "permanent"] as const) {
      try {
        const roots = this.roots(scope);
        lines.push(`${scope}: ${roots.length ? roots.join("\n  ") : "(none)"}`);
      } catch {
        lines.push(`${scope}: unavailable (check the directory grant store)`);
      }
    }
    return lines.join("\n");
  }

  async command(args: string, ctx: PiContextLike, excluded: readonly string[], disabled: boolean): Promise<string> {
    if (this.closed || path.resolve(ctx.cwd) !== this.store.cwd) throw new Error("session changed");
    if (!args || args === "list") return this.list();
    const match = /^(add|revoke)\s+(task|session|permanent)\s+(.+)$/.exec(args);
    if (!match) return usage;
    if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return "Directory changes require an interactive session.";
    const add = match[1] === "add";
    const scope = match[2] as Scope;
    const input = (match[3] ?? "").replace(/^(["'])(.*)\1$/, "$2");
    if (add && disabled) return "Enable the harness before adding directories.";
    if (add && scope === "task" && !this.taskId) return "No active task for a task grant.";
    return this.change(ctx, scope, input, add, excluded);
  }

  private async change(ctx: PiContextLike, scope: Scope, input: string, add: boolean, excluded: readonly string[]): Promise<string> {
    const taskId = this.taskId;
    // Revocation must work after deletion or replacement by a symlink.
    const target = add ? this.store.grantRoot(input) : localPath(ctx.cwd, input);
    if (add && excluded.some(root => isInsidePath(target, expandShortNames(path.resolve(ctx.cwd, root))))) return "Directory excluded by task policy.";
    const existing = this.roots(scope).find(root => normalizePathForCompare(root) === normalizePathForCompare(target));
    if (add && existing) return `Already granted (${scope}): ${existing}`;
    if (!add && !existing) return `No matching ${scope} grant.`;
    const root = existing ?? target;
    const prompt = `${add ? "Allow recursive file reads and writes" : "Revoke directory grant"} (${scope})?\nProject: ${this.store.cwd}\nDirectory: ${root}\nSensitive paths, exclusions and Pi Guard still apply.`;
    if (await ctx.ui.confirm("Harness directories", prompt) !== true) return "Directory grants unchanged.";
    if (this.closed || taskId !== this.taskId) return "Session or task changed; directory grants unchanged.";
    if (add && this.store.grantRoot(root) !== root) throw new Error("directory changed during confirmation");
    if (scope === "permanent") this.store.update(root, add);
    else if (add) this[scope].add(root);
    else this[scope].delete(root);
    return `${add ? "Granted" : "Revoked"} (${scope}): ${root}`;
  }

  /** Check the spelling and physical destination separately. No mutation of
   * Pi input, no bypass of the core deny rules or downstream tool hooks. */
  evaluate(call: ToolCallDescriptor, ctx: PolicyContext): PolicyDecision {
    const input = policyTarget(call);
    if (!input) return evaluateToolCall(call, ctx);
    if (this.closed || path.resolve(ctx.cwd) !== this.store.cwd) throw new Error("session changed");
    const target = localPath(ctx.cwd, input);
    const physical = physicalPath(target);
    const absolute = (root: string) => expandShortNames(path.resolve(ctx.cwd, root));
    const base = (ctx.allowedPaths.length ? ctx.allowedPaths : [ctx.cwd]).map(absolute);
    const excluded = ctx.excludedPaths.map(absolute);
    const check = (file: string, roots: string[], exclusions: string[]) => evaluateToolCall(
      { toolName: call.toolName, input: { path: file } },
      { ...ctx, allowedPaths: roots, excludedPaths: exclusions },
    );
    const lexical = check(target, base, excluded);
    const realExclusions = excluded.map(physicalPath);
    const resolved = check(physical, base.map(physicalPath), realExclusions);
    if (lexical.action === "allow" && resolved.action === "allow") return lexical;
    const denial = lexical.action === "allow" ? resolved : lexical;
    const grant = this.matchingRoot(target, physical);
    if (!grant) return denial;
    const granted = check(target, [grant], excluded);
    return granted.action === "allow" ? check(physical, [grant], realExclusions) : granted;
  }

  private matchingRoot(target: string, physical: string): string | undefined {
    if (isSensitivePath(target) || isSensitivePath(physical)) return undefined;
    if (this.store.protectedDirs.some(dir => isInsidePath(target, dir) || isInsidePath(physical, physicalPath(dir)))) return undefined;
    const matches = (root: string) => isInsidePath(target, root) && isInsidePath(physical, root) && this.store.grantRoot(root) === root;
    return [...this.task, ...this.session].find(matches) ?? this.store.read().find(matches);
  }
}
