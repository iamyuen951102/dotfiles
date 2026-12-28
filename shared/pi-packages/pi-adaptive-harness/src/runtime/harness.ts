/**
 * Harness runtime: the single place that wires core logic to Pi.
 *
 * Responsibilities are deliberately narrow:
 *  - load/validate config once per session;
 *  - route each user request and keep a persisted task record;
 *  - enforce policy on tool calls (allow / ask / deny);
 *  - turn observed command runs into evidence and evaluate gates;
 *  - write checkpoints before compaction.
 *
 * It never executes project scripts on its own, never mutates Pi's settings
 * except through the explicit disable/enable commands, and never imports
 * another extension's internals.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { HarnessConfig, HarnessMode } from "../core/config.ts";
import { evaluateBudget, budgetSummary, consume, exhaustedAction } from "../core/budget.ts";
import { adviseContext, buildCheckpoint, contextRatio, renderCheckpoint, shouldWriteCheckpointBeforeCompaction, type Checkpoint, type ContextAdvice } from "../core/checkpoint.ts";
import { makeEvidence, type EvidenceRecord } from "../core/evidence.ts";
import { evaluateGates, nextActionAfterGates, renderGateTable, type GateEvaluation, type ReviewFinding } from "../core/gates.ts";
import { DirectoryAccess } from "./directories.ts";
import { localPath } from "../adapters/directory-grants.ts";
import { describePolicy, isWriterRole, makeApproval, type PolicyContext } from "../core/policy.ts";
import { containsSecret, isSensitivePath } from "../core/redact.ts";
import { classifyTask, describeRoute, type RouteDecision } from "../core/router.ts";
import { applyEvent, canTransition, createTask, isTerminal, type TaskRecord } from "../core/state.ts";
import { computeRestorePlan, computeToolPlan, diffActive, groupBySource, type ToolPlan } from "../core/tools.ts";
import {
  formatConfigReport,
  formatDoctor,
  formatHelp,
  formatPlan,
  formatStatus,
  type DoctorCheck,
} from "../core/report.ts";
import { buildBrief, planStepsForMode, BRIEF_CUSTOM_TYPE } from "./brief.ts";
import {
  decodeAgentSettledEvent,
  decodeAgentStartEvent,
  decodeInputEvent,
  decodeToolCallEvent,
  decodeToolExecutionEnd,
  decodeToolExecutionStart,
  decodeToolResultEvent,
  mutableToolInput,
  readStringField,
  type ToolCallLike,
} from "./events.ts";
import { detectCapabilities, emptyCapabilityReport, type CapabilityReport } from "../adapters/capabilities.ts";
import { backupFile, ensureDir, loadHarnessConfig, resolveHarnessPaths, writeFileAtomic, type LoadedConfig } from "../adapters/config-files.ts";
import { classifyCommand, detectProject, type ProjectProfile } from "../adapters/project-detect.ts";
import { TaskStore, acquireLock } from "../adapters/state-store.ts";
import { TraceWriter } from "../adapters/trace.ts";
import { asString } from "../adapters/json-value.ts";
import type { PiApiLike, PiContextLike, PiToolInfo } from "../adapters/pi-types.ts";

const STATUS_KEY = "adaptive-harness";
const MAX_SCAN_BYTES = 200_000;
const MAX_SCAN_FILES = 60;
/**
 * File-level allowlist for deliberate fake secrets (test fixtures, docs).
 * It must be written in the file being scanned, so it shows up in review and
 * cannot be applied from a config a repository could tamper with.
 */
const SECRET_ALLOWLIST_PRAGMA = /harness:allow-secret|pragma:\s*allowlist[\s-]*secret/i;

export interface RuntimeOptions {
  env?: Record<string, string | undefined>;
  now?: () => Date;
}

export interface BriefResult {
  message: { customType: string; content: string; display: boolean };
}

interface GateInputs {
  detected: ProjectProfile["detected"];
  changedFiles: string[];
  scopeViolations: string[];
  secretFindings: string[];
  secretScanRan: boolean;
  secretScanFiles: number;
  reviewFindings: ReviewFinding[];
}

export class HarnessRuntime {
  private readonly pi: PiApiLike;
  private readonly env: Record<string, string | undefined>;
  private readonly now: () => Date;

  private loaded: LoadedConfig;
  private config: HarnessConfig;
  private capabilities: CapabilityReport;
  private project: ProjectProfile;
  private store: TaskStore;
  private trace: TraceWriter;

  private context: PiContextLike | undefined;
  private task: TaskRecord | undefined;
  private route: RouteDecision | undefined;
  private sessionMode: HarnessMode | undefined;
  private disabled: boolean;

  private originalActive: string[] = [];
  private baselineTools: string[] = [];
  private managedTools: string[] = [];
  private appliedProfile: string | undefined;

  /** Successful subagent spawns in the current agent run (all roles). */
  private activeSpawns = 0;
  /** Successful *writer* spawns in the current agent run (isolation rule). */
  private activeWriters = 0;
  /**
   * Role per subagent tool call. The role is only present on tool_call and
   * tool_execution_start, never on tool_execution_end, so it has to be picked
   * up earlier and matched by toolCallId.
   */
  private subagentRoles = new Map<string, string>();
  private ratiosCheckpointed = new Set<number>();
  private lastGates: GateEvaluation | undefined;
  private lastContextAdvice: ContextAdvice | undefined;
  private changedFiles = new Set<string>();
  private directories: DirectoryAccess;

  constructor(pi: PiApiLike, options: RuntimeOptions = {}) {
    this.pi = pi;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());

    // Only filesystem work here. Pi forbids calling action methods (getAllTools,
    // getActiveTools, getCommands, getSettings) while the extension is loading;
    // everything that touches the live registry happens in `init()` on
    // `session_start`.
    this.loaded = loadHarnessConfig({ cwd: process.cwd(), env: this.env });
    this.config = this.loaded.config;
    this.capabilities = emptyCapabilityReport();
    this.project = { kind: "unknown", detected: {}, scripts: {}, hasDocs: false };
    this.store = new TaskStore(process.cwd(), this.env);
    this.directories = new DirectoryAccess(process.cwd(), this.env);
    this.trace = new TraceWriter(process.cwd(), this.config, this.env, this.now());
    this.disabled = !this.config.enabled || this.loaded.fatal;
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                        */
  /* ---------------------------------------------------------------- */

  init(ctx: PiContextLike): void {
    this.directories.close();
    this.directories = new DirectoryAccess(ctx.cwd, this.env);
    this.task = undefined;
    this.changedFiles.clear();
    this.context = ctx;
    this.reloadConfig(ctx);

    this.originalActive = [...this.pi.getActiveTools()];
    this.baselineTools = this.pi.getAllTools().map((tool) => tool.name);
    this.capabilities = detectCapabilities(this.pi, this.env);
    this.project = detectProject(ctx.cwd);

    if (!this.disabled) {
      const latest = this.store.latestActive();
      if (latest) {
        this.task = latest.record;
        if (this.task.status === "running" || this.task.status === "verifying" || this.task.status === "repairing") {
          const paused = applyEvent(this.task, {
            type: "pause",
            reason: "restored from disk after a restart; verify the workspace before resuming",
            now: this.now(),
            key: `restore-${this.task.version}`,
          });
          if (paused.ok) {
            this.task = paused.record;
            this.persist();
          }
        }
      }
    }

    this.trace.write(
      {
        kind: "session",
        message: `harness ${this.disabled ? "disabled" : "enabled"}`,
        data: {
          mode: this.config.mode,
          configIssues: this.loaded.issues.length,
          delegation: this.capabilities.summary.subagents,
          task: this.task?.taskId,
        },
      },
      this.now(),
    );
    this.directories.syncTask(this.task);
    this.trace.cleanup(this.now());
    this.updateStatus();
  }

  shutdown(): void {
    this.directories.close();
    if (this.context?.mode === "tui") {
      this.context.ui.setStatus(STATUS_KEY, undefined);
    }
    this.trace.write({ kind: "session", message: "session shutdown", data: { task: this.task?.taskId } }, this.now());
  }

  private reloadConfig(ctx: PiContextLike): void {
    const trusted = ctx.isProjectTrusted?.() ?? false;
    this.loaded = loadHarnessConfig({ cwd: ctx.cwd, env: this.env, trusted });
    this.config = this.loaded.config;
    this.disabled = !this.config.enabled || this.loaded.fatal;
    this.store = new TaskStore(ctx.cwd, this.env);
    this.trace = new TraceWriter(ctx.cwd, this.config, this.env, this.now());
  }

  /* ---------------------------------------------------------------- */
  /* Routing                                                          */
  /* ---------------------------------------------------------------- */

  onInput(event: unknown): void {
    // Observation only. Commands are handled by Pi before `input` fires; we do
    // not rewrite user text, so no prompt is silently modified.
    if (this.disabled) return;
    const view = decodeInputEvent(event);
    if (view.source === "interactive" || view.source === "rpc") {
      this.activeSpawns = 0;
      this.activeWriters = 0;
    }
  }

  onBeforeAgentStart(event: unknown): BriefResult | undefined {
    if (this.disabled) return undefined;
    const view = decodeAgentStartEvent(event);
    if (view.messageType !== "user") return undefined;
    const prompt = view.prompt.trim();
    if (!prompt) return undefined;

    this.activeSpawns = 0;
    this.activeWriters = 0;
    const explicitMode = this.sessionMode ?? extractModePrefix(prompt);
    this.route = classifyTask({
      prompt,
      config: this.config,
      hints: {
        explicitMode,
        hasSubagents: this.capabilities.summary.subagents,
        hasWeb: this.capabilities.summary.web,
        hasTestRunner: Boolean(this.project.detected.tests),
      },
    });
    this.trace.write(
      { kind: "route", message: describeRoute(this.route), data: { mode: this.route.mode, risk: this.route.risk, confidence: this.route.confidence, reasons: this.route.reasons.slice(0, 6), prompt: this.trace.maybePrompt(prompt) } },
      this.now(),
    );

    const hasActiveTask = this.task !== undefined && !isTerminal(this.task.status);
    if (hasActiveTask) {
      this.appendFollowUp(prompt);
    } else {
      this.beginNewTask(prompt);
    }

    this.updateStatus();
    if (!this.task) return undefined;
    const brief = buildBrief({
      task: this.task,
      route: this.route,
      config: this.config,
      gates: this.lastGates?.gates,
      contextAdvice: this.lastContextAdvice,
    });
    return { message: { customType: BRIEF_CUSTOM_TYPE, content: brief, display: false } };
  }

  private beginNewTask(prompt: string): void {
    if (!this.route) return;
    this.task = createTask({
      objective: prompt,
      mode: this.route.mode,
      cwd: this.context?.cwd ?? process.cwd(),
      limits: this.config.limits,
      steps: planStepsForMode(this.route.mode).map((step, index) => ({
        id: `S${index + 1}`,
        title: step.title,
        role: step.role,
        dependsOn: (step.dependsOn ?? []).map((dep) => `S${dep + 1}`),
      })),
      now: this.now(),
      sessionId: this.context?.sessionManager.getSessionId(),
    });
    const routed = applyEvent(this.task, { type: "route", now: this.now(), key: `route-${this.task.version}` });
    if (routed.ok) this.task = routed.record;
    const planned = applyEvent(this.task, { type: "plan", now: this.now(), key: `plan-${this.task.version}` });
    if (planned.ok) this.task = planned.record;
    this.changedFiles.clear();
    this.ratiosCheckpointed.clear();
    this.lastGates = undefined;
    this.persist();
  }

  private appendFollowUp(prompt: string): void {
    const current = this.task;
    if (!current) return;
    const noted = applyEvent(current, {
      type: "note",
      reason: `follow-up prompt: ${prompt.slice(0, 300)}`,
      now: this.now(),
      key: `note-${current.version}`,
    });
    if (noted.ok) this.task = noted.record;
    this.persist();
  }

  private policyContext(): PolicyContext {
    return {
      cwd: this.context?.cwd ?? process.cwd(),
      config: this.config,
      allowedPaths: this.task?.scope.allowedPaths ?? [],
      excludedPaths: this.task?.scope.excludedPaths ?? [],
      hasUI: this.context?.hasUI ?? false,
      mode: this.context?.mode ?? "print",
      approvals: this.task?.approvals ?? [],
      now: this.now(),
      activeWriters: this.activeWriters,
      isolationAvailable: false,
    };
  }

  async onToolCall(event: unknown, live?: PiContextLike): Promise<{ block: boolean; reason?: string } | undefined> {
    try {
      if (!this.disabled && live && this.context && path.resolve(live.cwd) !== path.resolve(this.context.cwd)) {
        return { block: true, reason: "harness: project changed; reload before using tools" };
      }
      return await this.decideToolCall(event);
    } catch (error) {
      // Fail closed: a policy evaluation that throws must not become an allow.
      this.trace.write({ kind: "policy", message: "policy evaluation failed", data: { error: (error as Error).message } }, this.now());
      return { block: true, reason: `harness: policy evaluation failed (${(error as Error).message}); tool call blocked` };
    }
  }

  private async decideToolCall(event: unknown): Promise<{ block: boolean; reason?: string } | undefined> {
    if (this.disabled) return undefined;
    const view = decodeToolCallEvent(event);
    if (!view.toolName) return undefined;

    // Delegation budget and tool profile.
    if (view.toolName === "subagent") {
      if (this.activeSpawns >= this.config.limits.maxParallelAgents) {
        return {
          block: true,
          reason: `harness: parallel delegation limit reached (${this.config.limits.maxParallelAgents}). Wait for running subagents or raise limits.maxParallelAgents.`,
        };
      }
      const liveInput = mutableToolInput(event as ToolCallLike);
      if (liveInput) this.applyDelegationProfile(liveInput);
      this.subagentRoles.set("", readStringField(view.input, "agent") ?? "unknown");
    }

    const ctx = this.policyContext();
    const decision = this.directories.evaluate({ toolName: view.toolName, input: view.input }, ctx);
    if (decision.action === "allow") {
      if (decision.risk !== "low") {
        this.trace.write({ kind: "policy", message: `allow ${view.toolName}`, data: { reason: decision.reason, risk: decision.risk } }, this.now());
      }
      return undefined;
    }

    if (decision.action === "ask") {
      const prompt = [
        `harness policy: ${decision.reason}`,
        `tool: ${view.toolName}`,
        ...(decision.approvalAction ? [`action: ${decision.approvalAction}`] : []),
        "Approve for 30 minutes?",
      ].join("\n");
      const approved = await this.context?.ui.confirm("Harness approval", prompt);
      if (approved) {
        if (this.task && decision.approvalAction) {
          const approval = makeApproval(decision.approvalAction, decision.approvalScope ?? ctx.cwd, this.now());
          this.task = { ...this.task, approvals: [...this.task.approvals, approval], version: this.task.version + 1, updatedAt: this.now().toISOString() };
          this.persist();
        }
        this.trace.write({ kind: "policy", message: `approved ${view.toolName}`, data: { action: decision.approvalAction, risk: decision.risk } }, this.now());
        return undefined;
      }
      this.trace.write({ kind: "policy", message: `denied by user ${view.toolName}`, data: { reason: decision.reason } }, this.now());
      return { block: true, reason: `harness: ${decision.reason} (not approved)` };
    }

    this.trace.write({ kind: "policy", message: `deny ${view.toolName}`, data: { reason: decision.reason, risk: decision.risk } }, this.now());
    return { block: true, reason: `harness: ${decision.reason}` };
  }

  private applyDelegationProfile(input: Record<string, unknown>): void {
    if (input.tools !== undefined) return; // caller was explicit; don't override
    const agent = readStringField(input, "agent");
    if (!agent) return;
    const profile = this.config.tools.profiles[agent];
    if (!profile || profile.include.length === 0 || profile.include.includes("*")) return;
    const tools = profile.include.filter((name) => !profile.exclude.includes(name));
    if (tools.length > 0) input.tools = tools.join(",");
  }

  onToolExecutionStart(event: unknown): void {
    if (this.disabled) return;
    const view = decodeToolExecutionStart(event);
    if (view.toolName === "subagent") {
      // Pi fires tool_execution_start *before* tool_call. Counting here would
      // make the policy see a phantom writer and block the first delegation,
      // so this only records the attempt and remembers the role.
      const role = readStringField(view.args, "agent") ?? this.subagentRoles.get("") ?? "unknown";
      this.subagentRoles.set(view.toolCallId, role);
      this.trace.write({ kind: "delegation", message: "subagent spawn attempt", data: { role } }, this.now());
    }
  }

  onToolExecutionEnd(event: unknown): void {
    if (this.disabled) return;
    const view = decodeToolExecutionEnd(event);
    if (view.toolName !== "subagent") return;

    if (view.isError) {
      this.subagentRoles.delete(view.toolCallId);
      this.trace.write({ kind: "delegation", message: "subagent failed to start", data: {} }, this.now());
      this.addEvidence(
        makeEvidence({
          kind: "manual",
          source: "subagent",
          summary: "subagent spawn failed (delegation degraded)",
          exitCode: 1,
          now: this.now(),
          taskId: this.task?.taskId,
        }),
      );
      return;
    }

    // A spawn only counts once it succeeded: failed attempts must not burn the
    // delegation budget or the concurrency slots.
    this.activeSpawns += 1;
    const role =
      readStringField(view.args, "agent") ??
      this.subagentRoles.get(view.toolCallId) ??
      this.subagentRoles.get("") ??
      "unknown";
    this.subagentRoles.delete(view.toolCallId);
    if (isWriterRole(role)) this.activeWriters += 1;
    if (this.task) {
      this.task = { ...this.task, usage: consume(this.task.usage, "delegations", this.now()) };
      this.persist();
    }
    this.trace.write(
      { kind: "delegation", message: "subagent spawned", data: { role, activeSpawns: this.activeSpawns, activeWriters: this.activeWriters } },
      this.now(),
    );
    this.updateStatus();
  }

  onToolResult(event: unknown): void {
    if (this.disabled) return;
    const view = decodeToolResultEvent(event);

    if (view.toolName === "write" || view.toolName === "edit") {
      const target = asString(view.input.path);
      if (target && !view.isError) this.changedFiles.add(target);
    }

    if (view.toolName === "bash" || view.toolName === "powershell") {
      const command = asString(view.input.command) ?? "";
      const kind = classifyCommand(command);
      if (kind) {
        this.addEvidence(
          makeEvidence({
            kind,
            source: view.toolName,
            command,
            exitCode: view.exitCode ?? (view.isError ? 1 : 0),
            summary: `${kind} command ${view.isError ? "failed" : "completed"}: ${view.textPreview.slice(0, 160)}`,
            now: this.now(),
            taskId: this.task?.taskId,
          }),
        );
      } else if (view.isError) {
        this.trace.write({ kind: "tool", message: "bash error", data: { command, preview: view.textPreview.slice(0, 200) } }, this.now());
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Budget, context, checkpoints                                     */
  /* ---------------------------------------------------------------- */

  onTurnEnd(): void {
    if (this.disabled) return;
    if (this.task) {
      this.task = { ...this.task, usage: consume(this.task.usage, "steps", this.now()) };
      this.persist();
    }
    this.refreshContextAdvice();
    this.updateStatus();
  }

  private refreshContextAdvice(): void {
    const usage = this.context?.getContextUsage();
    const ratio = contextRatio(usage);
    this.lastContextAdvice = adviseContext(ratio, this.config);
    if (!this.task || ratio.ratio === null) return;
    if (ratio.ratio >= this.config.context.checkpointAtRatio) {
      const bucket = Math.floor(ratio.ratio * 10);
      if (!this.ratiosCheckpointed.has(bucket)) {
        this.ratiosCheckpointed.add(bucket);
        this.writeCheckpoint(`context at ${(ratio.ratio * 100).toFixed(0)}%`);
      }
    }
  }

  writeCheckpoint(reason: string): string | undefined {
    if (!this.task || !shouldWriteCheckpointBeforeCompaction(this.task)) return undefined;
    try {
      const budget = evaluateBudget(this.task.usage, this.config.limits, this.now());
      const checkpoint: Checkpoint = buildCheckpoint({
        task: this.task,
        budget: budget.statuses,
        uncommittedFiles: [...this.changedFiles],
        failures: this.lastGates?.blockers ?? [],
        next: reason,
        now: this.now(),
      });
      const paths = resolveHarnessPaths(this.context?.cwd ?? process.cwd(), this.env);
      ensureDir(paths.checkpointDir);
      const file = path.join(paths.checkpointDir, `${this.task.taskId}-${this.now().getTime().toString(36)}.md`);
      writeFileAtomic(file, `${renderCheckpoint(checkpoint)}\n`);
      this.task = {
        ...this.task,
        checkpoints: [...this.task.checkpoints, path.basename(file)].slice(-10),
        version: this.task.version + 1,
        updatedAt: this.now().toISOString(),
      };
      this.persist();
      this.trace.write({ kind: "checkpoint", message: "checkpoint written", data: { file: path.basename(file), reason } }, this.now());
      return file;
    } catch (error) {
      this.trace.write({ kind: "error", message: "checkpoint failed", data: { error: (error as Error).message } }, this.now());
      return undefined;
    }
  }

  onBeforeCompact(): void {
    if (this.disabled) return;
    const file = this.writeCheckpoint("pre-compaction checkpoint");
    if (file && this.context?.mode === "tui") {
      this.context.ui.notify(`harness checkpoint saved before compaction`, "info");
    }
  }

  onCompact(): void {
    if (this.disabled) return;
    this.refreshContextAdvice();
    this.updateStatus();
  }

  /* ---------------------------------------------------------------- */
  /* Gates                                                            */
  /* ---------------------------------------------------------------- */

  async onAgentSettled(event: unknown): Promise<void> {
    if (this.disabled) return;
    const view = decodeAgentSettledEvent(event);
    if (view.aborted) {
      this.trace.write({ kind: "task", message: "run aborted; task not completed", data: { task: this.task?.taskId } }, this.now());
      this.updateStatus();
      return;
    }
    if (!this.task || this.task.status !== "running") {
      this.updateStatus();
      return;
    }
    const verifying = applyEvent(this.task, { type: "verify", now: this.now(), key: `verify-${this.task.version}` });
    if (verifying.ok) this.task = verifying.record;
    await this.refreshGates();
    this.afterGates();
    this.persist();
    this.updateStatus();
  }

  private async refreshGates(): Promise<void> {
    if (!this.task) return;
    const inputs = await this.collectGateInputs();
    this.lastGates = evaluateGates({
      mode: this.task.mode,
      config: this.config,
      evidence: this.task.evidence,
      criteria: this.task.acceptanceCriteria,
      detected: { ...inputs.detected, changedFiles: inputs.changedFiles, hasDocs: this.project.hasDocs },
      reviewFindings: inputs.reviewFindings,
      scopeViolations: inputs.scopeViolations,
      secretFindings: inputs.secretFindings,
      secretScanRan: inputs.secretScanRan,
      secretScanFiles: inputs.secretScanFiles,
    });
    this.trace.write({ kind: "gate", message: `gates ${this.lastGates.decision}`, data: { summary: this.lastGates.summary, blockers: this.lastGates.blockers } }, this.now());
  }

  private async collectGateInputs(): Promise<GateInputs> {
    const changedFiles = await this.collectChangedFiles();
    const ctx = this.policyContext();
    const scopeViolations: string[] = [];
    const scannable: string[] = [];
    const sensitive: string[] = [];
    for (const file of changedFiles) {
      try {
        const decision = this.directories.evaluate({ toolName: "write", input: { path: file } }, ctx);
        if (decision.action === "allow") {
          scannable.push(file);
          continue;
        }
      } catch {
        // Never scan an unresolvable or no-longer-authorized path.
      }
      if (isSensitivePath(file)) sensitive.push(`${file} (sensitive path, not read)`);
      scopeViolations.push(file);
    }
    const scan = this.scanForSecrets(scannable);
    return {
      detected: this.project.detected,
      changedFiles,
      scopeViolations,
      secretFindings: [...sensitive, ...scan.findings],
      secretScanRan: scan.scanned > 0,
      secretScanFiles: scan.scanned,
      reviewFindings: [],
    };
  }

  private async collectChangedFiles(): Promise<string[]> {
    const files = new Set(this.changedFiles);
    try {
      // `-uall` expands untracked directories into files; without it, a new
      // directory appears as a single `dir/` entry and the scan would see
      // nothing to inspect.
      const result = await this.pi.exec("git", ["status", "--porcelain", "-uall"], { cwd: this.context?.cwd ?? process.cwd(), timeout: 10_000 });
      this.trace.write({ kind: "tool", message: "git status", data: { code: result.code, bytes: result.stdout.length } }, this.now());
      if (result.code === 0) {
        for (const line of result.stdout.split(/\r?\n/)) {
          const trimmed = line.slice(3).trim();
          if (!trimmed) continue;
          const renamed = trimmed.includes(" -> ") ? trimmed.split(" -> ").pop() : trimmed;
          if (renamed) files.add(renamed.replace(/^"|"$/g, ""));
        }
      }
    } catch (error) {
      // git missing or not a repo: fall back to observed write targets.
      this.trace.write({ kind: "error", message: "git status failed", data: { error: (error as Error).message } }, this.now());
    }
    return [...files];
  }

  private scanForSecrets(files: readonly string[]): { findings: string[]; scanned: number } {
    const cwd = this.context?.cwd ?? process.cwd();
    const findings: string[] = [];
    let scanned = 0;
    for (const relative of files.slice(0, MAX_SCAN_FILES)) {
      if (isSensitivePath(relative)) {
        findings.push(`${relative} (sensitive path, not read)`);
        continue;
      }
      const absolute = localPath(cwd, relative);
      try {
        const stat = fs.statSync(absolute);
        if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;
        const content = fs.readFileSync(absolute, "utf8");
        scanned += 1;
        if (content.slice(0, 2000).includes("\u0000")) continue; // binary file
        // Deliberate fixtures opt out in-file; a real key in a test still trips
        // the scan unless someone edits the file to add the pragma.
        if (SECRET_ALLOWLIST_PRAGMA.test(content)) continue;
        // `containsSecret` compares against the *untruncated* redaction; using
        // `sanitize()` here would flag every file longer than the display cap.
        if (containsSecret(content)) findings.push(relative);
      } catch {
        // unreadable file: skip, the report stays honest about what was scanned
      }
    }
    return { findings, scanned };
  }

  private afterGates(): void {
    if (!this.task || !this.lastGates) return;
    const remaining = this.config.limits.maxRepairAttempts - this.task.usage.repairAttempts;
    const action = nextActionAfterGates(this.lastGates, remaining);
    if (action.action === "complete") {
      this.context?.ui.notify(`harness gates pass — run /harness verify --accept to complete the task`, "info");
      return;
    }
    if (action.action === "repair" && remaining > 0) {
      const repaired = applyEvent(this.task, {
        type: "repair",
        now: this.now(),
        key: `repair-${this.task.version}`,
        reason: action.reason,
      });
      if (repaired.ok) {
        this.task = { ...repaired.record, usage: consume(repaired.record.usage, "repairAttempts", this.now()) };
        this.context?.ui.notify(`harness: gates failed — repair attempt ${this.task.usage.repairAttempts}/${this.config.limits.maxRepairAttempts}`, "warning");
      }
      return;
    }
    const blocked = applyEvent(this.task, {
      type: "block",
      now: this.now(),
      key: `block-${this.task.version}`,
      reason: action.reason || "gates failed",
    });
    if (blocked.ok) this.task = blocked.record;
    this.context?.ui.notify(`harness: task blocked — ${action.reason}`, "warning");
  }

  /* ---------------------------------------------------------------- */
  /* Commands                                                         */
  /* ---------------------------------------------------------------- */

  async handleCommand(args: string, ctx: PiContextLike): Promise<void> {
    this.context = ctx;
    const [sub = "status", ...rest] = args.trim().split(/\s+/).filter(Boolean);
    try {
      switch (sub) {
        case "status":
          this.notify(ctx, this.statusLines().join("\n"));
          return;
        case "doctor":
          this.notify(ctx, (await this.doctorLines()).join("\n"));
          return;
        case "config":
          this.notify(ctx, this.configLines().join("\n"));
          return;
        case "plan":
          this.notify(ctx, formatPlan(this.task, this.lastGates?.gates).join("\n"));
          return;
        case "mode":
          this.setMode(rest[0], ctx);
          return;
        case "tools":
          this.handleTools(rest[0], ctx);
          return;
        case "pause":
          this.pause(ctx);
          return;
        case "resume":
          this.resume(rest[0], ctx);
          return;
        case "cancel":
          this.cancel(ctx);
          return;
        case "disable":
          this.setEnabled(false, ctx);
          return;
        case "enable":
          this.setEnabled(true, ctx);
          return;
        case "dirs": {
          const result = await this.directories.command(args.trim().slice(sub.length).trim(), ctx, this.task?.scope.excludedPaths ?? [], this.disabled);
          this.notify(ctx, result);
          return;
        }
        case "approve":
          this.approve(rest.join(" "), ctx);
          return;
        case "verify":
          await this.verify(rest, ctx);
          return;
        case "help":
        default:
          this.notify(ctx, formatHelp().join("\n"));
      }
    } catch (error) {
      this.trace.write({ kind: "error", message: "command failed", data: { sub, error: (error as Error).message } }, this.now());
      this.notify(ctx, `harness: command failed — ${(error as Error).message}`, "error");
    }
  }

  private notify(ctx: PiContextLike, message: string, type: "info" | "warning" | "error" = "info"): void {
    if (ctx.hasUI) ctx.ui.notify(message, type);
    else process.stdout.write(`${message}\n`);
  }

  private statusLines(): string[] {
    const budget = evaluateBudget(this.task?.usage ?? { steps: 0, repairAttempts: 0, reviewAttempts: 0, milestones: 0, delegations: 0 }, this.config.limits, this.now());
    const lines = formatStatus({
      config: this.config,
      task: this.task,
      budget: budget.statuses,
      route: this.route,
      contextAdvice: this.lastContextAdvice,
      capabilities: this.capabilities.summary,
      toolsActive: this.pi.getActiveTools().length,
      toolsTotal: this.pi.getAllTools().length,
      disabled: this.disabled,
      configIssues: this.loaded.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`),
    });
    if (this.lastGates) {
      lines.push(`gates    ${this.lastGates.summary} · ${this.lastGates.decision}`);
      for (const blocker of this.lastGates.blockers.slice(0, 3)) lines.push(`  ! ${blocker}`);
    }
    return lines;
  }

  private configLines(): string[] {
    return formatConfigReport({
      config: this.config,
      applied: this.loaded.merge.applied,
      issues: this.loaded.issues,
      sources: this.loaded.sources,
    });
  }

  private async doctorLines(): Promise<string[]> {
    const checks: DoctorCheck[] = [];
    checks.push({ name: "node", status: "info", detail: process.version });
    checks.push({ name: "platform", status: "info", detail: `${process.platform} ${process.arch}` });
    checks.push({ name: "agent dir", status: "info", detail: resolveHarnessPaths(this.context?.cwd ?? process.cwd(), this.env).agentDir });
    checks.push({ name: "data dir", status: this.dataDirWritable() ? "ok" : "fail", detail: resolveHarnessPaths(this.context?.cwd ?? process.cwd(), this.env).dataDir });
    checks.push({
      name: "config",
      status: configStatus(this.loaded),
      detail: this.loaded.fatal ? `${this.loaded.issues.length} error(s); automation disabled` : "valid",
    });
    checks.push({
      name: "project",
      status: "info",
      detail: `${this.project.kind}; tests=${this.project.detected.tests ?? "none"} lint=${this.project.detected.lint ?? "none"}`,
    });
    checks.push({
      name: "delegation",
      status: this.capabilities.summary.subagents ? "ok" : "warn",
      detail: this.capabilities.summary.subagents ? `mux=${this.capabilities.multiplexer}` : (this.capabilities.summary.delegationReason ?? "unavailable"),
    });
    const harnessCommands = this.pi.getCommands().filter((command) => command.name === "harness");
    checks.push({
      name: "command conflicts",
      status: harnessCommands.length > 1 ? "warn" : "ok",
      detail: harnessCommands.length > 1 ? `${harnessCommands.length} extensions register /harness` : "none",
    });
    checks.push({ name: "policy", status: "info", detail: describePolicy(this.policyContext()).join("; ") });
    const permissionLayer = this.permissionLayer();
    if (this.config.safety.deferCommandsToPi || this.config.safety.deferReadPathsToPi) {
      checks.push({
        name: "permission owner",
        status: permissionLayer.present ? "ok" : "fail",
        detail: permissionLayer.present
          ? `deferral enabled; ${permissionLayer.detail} decides allow/ask/deny`
          : `${permissionLayer.detail} — command/read deferral is enabled but nothing else decides; set safety.defer*ToPi:false or configure a guard`,
      });
    }
    const budget = evaluateBudget(this.task?.usage ?? { steps: 0, repairAttempts: 0, reviewAttempts: 0, milestones: 0, delegations: 0 }, this.config.limits, this.now());
    checks.push({ name: "budget", status: budget.ok ? "ok" : "warn", detail: `${budgetSummary(budget.statuses)} · ${exhaustedAction(budget).reason}` });
    return formatDoctor(checks, this.capabilities.summary);
  }

  /**
   * Whether Pi's own permission layer (the `guard` block in settings.json) is
   * configured. Plain file read: the harness never imports another extension.
   */
  private permissionLayer(): { present: boolean; detail: string } {
    try {
      const dir = resolveHarnessPaths(this.context?.cwd ?? process.cwd(), this.env).agentDir;
      const raw = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
      const settings = JSON.parse(raw) as { guard?: { enabled?: unknown; rules?: unknown } };
      const guard = settings.guard;
      const hasRules = guard !== undefined && typeof guard.rules === "object" && guard.rules !== null;
      if (guard?.enabled === true && hasRules) return { present: true, detail: "settings.json → guard" };
      return { present: false, detail: "settings.json has no enabled guard block" };
    } catch (error) {
      return { present: false, detail: `cannot read settings.json (${(error as Error).message})` };
    }
  }

  private dataDirWritable(): boolean {
    try {
      const dir = resolveHarnessPaths(this.context?.cwd ?? process.cwd(), this.env).dataDir;
      ensureDir(dir);
      fs.accessSync(dir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  private setMode(mode: string | undefined, ctx: PiContextLike): void {
    const allowed: HarnessMode[] = ["auto", "quick", "standard", "complex", "autonomous"];
    if (!mode || !allowed.includes(mode as HarnessMode)) {
      this.notify(ctx, `harness: mode must be one of ${allowed.join(", ")}`, "warning");
      return;
    }
    this.sessionMode = mode as HarnessMode;
    this.trace.write({ kind: "session", message: `mode set to ${mode}`, data: {} }, this.now());
    this.notify(ctx, `harness: session mode = ${mode}${mode === "autonomous" ? " (bounded by limits.maxMilestones)" : ""}`);
    this.updateStatus();
  }

  private handleTools(profileName: string | undefined, ctx: PiContextLike): void {
    const all: PiToolInfo[] = this.pi.getAllTools();
    if (!profileName) {
      const groups = groupBySource(all.map((tool) => ({ name: tool.name, source: tool.sourceInfo?.source ?? tool.sourceInfo?.path ?? "unknown", exposure: tool.exposure })));
      const active = new Set(this.pi.getActiveTools());
      const lines = [`tools: ${active.size}/${all.length} active`, `profiles: ${Object.keys(this.config.tools.profiles).join(", ")}`];
      for (const group of groups.slice(0, 12)) {
        const names = group.tools.slice(0, 8).map((name) => (active.has(name) ? name : `-${name}`));
        lines.push(`  ${group.source}: ${names.join(" ")}${group.tools.length > 8 ? ` …+${group.tools.length - 8}` : ""}`);
      }
      this.notify(ctx, lines.join("\n"));
      return;
    }
    const profile = this.config.tools.profiles[profileName];
    if (!profile) {
      this.notify(ctx, `harness: unknown profile "${profileName}" (known: ${Object.keys(this.config.tools.profiles).join(", ")})`, "warning");
      return;
    }
    const plan: ToolPlan = computeToolPlan(
      all.map((tool) => ({ name: tool.name, source: tool.sourceInfo?.source ?? "unknown", exposure: tool.exposure })),
      this.pi.getActiveTools(),
      profile,
      this.config.tools.unknownToolPolicy,
      this.baselineTools,
    );
    if (this.managedTools.length === 0) this.originalActive = [...this.pi.getActiveTools()];
    this.pi.setActiveTools(plan.active);
    this.managedTools = [...new Set([...this.managedTools, ...plan.active, ...plan.disabled])];
    this.appliedProfile = profileName;
    const diff = diffActive(this.originalActive, plan.active);
    this.trace.write({ kind: "tool", message: `profile ${profileName} applied`, data: { active: plan.active.length, added: diff.added, removed: diff.removed } }, this.now());
    this.notify(
      ctx,
      [
        `harness: profile "${profileName}" applied — ${plan.active.length} active`,
        diff.added.length > 0 ? `enabled: ${diff.added.join(", ")}` : "enabled: (none)",
        diff.removed.length > 0 ? `disabled: ${diff.removed.join(", ")}` : "disabled: (none)",
        plan.missing.length > 0 ? `missing: ${plan.missing.join(", ")}` : "",
        plan.inherited.length > 0 ? `inherited (dynamic): ${plan.inherited.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  private restoreTools(): void {
    if (this.managedTools.length === 0) return;
    const plan = computeRestorePlan(this.managedTools, this.pi.getActiveTools(), this.originalActive);
    this.pi.setActiveTools(plan.active);
    this.trace.write({ kind: "tool", message: "tools restored", data: { restored: plan.restored } }, this.now());
    this.managedTools = [];
    this.appliedProfile = undefined;
  }

  private pause(ctx: PiContextLike): void {
    if (!this.task) {
      this.notify(ctx, "harness: no active task to pause", "warning");
      return;
    }
    const paused = applyEvent(this.task, { type: "pause", now: this.now(), key: `pause-${this.task.version}`, reason: "paused by user" });
    if (!paused.ok) {
      this.notify(ctx, `harness: cannot pause — ${paused.error}`, "warning");
      return;
    }
    this.task = paused.record;
    const file = this.writeCheckpoint("paused by user");
    this.persist();
    this.updateStatus();
    this.notify(ctx, `harness: paused ${this.task.taskId}${file ? ` · checkpoint ${path.basename(file)}` : ""}`);
  }

  private resume(taskId: string | undefined, ctx: PiContextLike): void {
    if (taskId) {
      const loaded = this.store.load(taskId);
      if (!loaded) {
        this.notify(ctx, `harness: task ${taskId} not found`, "warning");
        return;
      }
      this.task = loaded.record;
      this.directories.syncTask(this.task);
    }
    if (!this.task) {
      this.notify(ctx, "harness: no task to resume", "warning");
      return;
    }
    const resumed = applyEvent(this.task, { type: "resume", now: this.now(), key: `resume-${this.task.version}` });
    if (!resumed.ok) {
      this.notify(ctx, `harness: cannot resume — ${resumed.error}`, "warning");
      return;
    }
    this.task = resumed.record;
    this.persist();
    this.updateStatus();
    this.notify(
      ctx,
      [
        `harness: resumed ${this.task.taskId} (${this.task.status})`,
        "re-check the workspace before continuing: `git status --porcelain` should match the checkpoint list.",
      ].join("\n"),
    );
  }

  private cancel(ctx: PiContextLike): void {
    if (!this.task) {
      this.notify(ctx, "harness: no task to cancel", "warning");
      return;
    }
    const cancelled = applyEvent(this.task, { type: "cancel", now: this.now(), key: `cancel-${this.task.version}`, reason: "cancelled by user" });
    if (!cancelled.ok) {
      this.notify(ctx, `harness: cannot cancel — ${cancelled.error}`, "warning");
      return;
    }
    this.task = cancelled.record;
    this.persist();
    this.updateStatus();
    this.notify(ctx, `harness: cancelled ${this.task.taskId}`);
  }

  private setEnabled(enabled: boolean, ctx: PiContextLike): void {
    const paths = resolveHarnessPaths(ctx.cwd, this.env);
    try {
      const backup = backupFile(paths.userConfig);
      const current = this.loaded.merge.config;
      const next: HarnessConfig = { ...current, enabled };
      writeFileAtomic(paths.userConfig, `${JSON.stringify(next, null, 2)}\n`);
      this.disabled = !enabled;
      if (!enabled) this.restoreTools();
      this.trace.write({ kind: "session", message: `harness ${enabled ? "enabled" : "disabled"}`, data: { config: paths.userConfig, backup } }, this.now());
      this.updateStatus();
      this.notify(ctx, `harness: ${enabled ? "enabled" : "disabled"} (config: ${paths.userConfig}${backup ? `, backup: ${path.basename(backup)}` : ""})`);
    } catch (error) {
      this.notify(ctx, `harness: could not write config — ${(error as Error).message}`, "error");
    }
  }

  private approve(action: string, ctx: PiContextLike): void {
    if (!action) {
      this.notify(ctx, "harness: usage /harness approve <action> (e.g. bash:git)", "warning");
      return;
    }
    if (!ctx.hasUI) {
      this.notify(ctx, "harness: approvals require an interactive session", "warning");
      return;
    }
    if (!this.task) {
      this.notify(ctx, "harness: no active task; approvals are scoped to a task", "warning");
      return;
    }
    const approval = makeApproval(action, ctx.cwd, this.now());
    this.task = { ...this.task, approvals: [...this.task.approvals, approval], version: this.task.version + 1, updatedAt: this.now().toISOString() };
    this.persist();
    this.notify(ctx, `harness: approved "${action}" until ${approval.expiresAt}`);
  }

  private async verify(rest: readonly string[], ctx: PiContextLike): Promise<void> {
    if (!this.task) {
      this.notify(ctx, "harness: no active task to verify", "warning");
      return;
    }
    if (this.task.status === "completed") {
      this.notify(ctx, `harness: task ${this.task.taskId} is already completed`);
      return;
    }
    if (canTransition(this.task.status, "verifying")) {
      const verifying = applyEvent(this.task, { type: "verify", now: this.now(), key: `verify-${this.task.version}` });
      if (verifying.ok) this.task = verifying.record;
    }
    await this.refreshGates();

    const accept = rest.includes("--accept");
    if (accept) {
      const outcome = await this.acceptIfGatesPass();
      const lines = [
        `gates: ${this.lastGates?.summary ?? "unknown"} · ${this.lastGates?.decision ?? "unknown"}`,
        renderGateTable(this.lastGates?.gates ?? []),
      ];
      for (const blocker of this.lastGates?.blockers ?? []) lines.push(`! ${blocker}`);
      this.persist();
      this.updateStatus();
      this.notify(ctx, [...lines, outcome.message].join("\n"), outcome.ok ? "info" : "warning");
      return;
    }

    const lines = [`gates: ${this.lastGates?.summary ?? "unknown"} · ${this.lastGates?.decision ?? "unknown"}`, renderGateTable(this.lastGates?.gates ?? [])];
    for (const blocker of this.lastGates?.blockers ?? []) lines.push(`! ${blocker}`);
    this.persist();
    this.updateStatus();
    this.notify(ctx, lines.join("\n"));
  }

  /**
   * Two-phase accept.
   *
   * Requirement mapping cannot pass until criteria are marked satisfied, and
   * criteria must not be marked satisfied unless everything else passed. So:
   * if requirement_mapping is the *only* blocker and at least one piece of
   * evidence exists, attach that evidence to every criterion, re-evaluate, and
   * only then complete. Any other blocker fails closed.
   */
  private async acceptIfGatesPass(): Promise<{ ok: boolean; message: string }> {
    if (!this.task) return { ok: false, message: "harness: no active task" };

    // Completion is only legal from `verifying`; move there first so a task
    // that never reached agent_settled can still be verified explicitly.
    if (canTransition(this.task.status, "verifying")) {
      const verifying = applyEvent(this.task, { type: "verify", now: this.now(), key: `verify-${this.task.version}` });
      if (verifying.ok) this.task = verifying.record;
    }

    const onlyRequirementMapping = (): boolean => {
      const gates = this.lastGates?.gates ?? [];
      // Non-required gates may legitimately be not_run (no lint script, no
      // review for a standard task); only required gates must pass.
      const othersPass = gates.every(
        (gate) =>
          gate.id === "requirement_mapping" ||
          gate.status === "pass" ||
          gate.status === "not_applicable" ||
          (!gate.required && gate.status === "not_run"),
      );
      return othersPass && (this.lastGates?.blockers ?? []).every((blocker) => blocker.startsWith("requirement_mapping"));
    };

    if (this.lastGates?.decision !== "pass" && onlyRequirementMapping()) {
      const evidenceIds = [...new Set((this.lastGates?.gates ?? []).flatMap((gate) => gate.evidenceIds))];
      if (evidenceIds.length === 0) {
        return { ok: false, message: "harness: cannot accept — no evidence was recorded for this task" };
      }
      const criteria = this.task.acceptanceCriteria.map((criterion) => ({
        ...criterion,
        status: "pass" as const,
        evidenceIds: [...new Set([...criterion.evidenceIds, ...evidenceIds])],
      }));
      this.task = { ...this.task, acceptanceCriteria: criteria, version: this.task.version + 1, updatedAt: this.now().toISOString() };
      await this.refreshGates();
    }

    if (this.lastGates?.decision !== "pass") {
      return { ok: false, message: "harness: cannot accept — gates are not passing" };
    }

    const completed = applyEvent(this.task, { type: "complete", now: this.now(), key: `complete-${this.task.version}` });
    if (!completed.ok) return { ok: false, message: `harness: cannot complete — ${completed.error}` };
    this.task = completed.record;
    return { ok: true, message: `harness: task ${this.task.taskId} completed with recorded evidence` };
  }

  /* ---------------------------------------------------------------- */
  /* Persistence and status                                           */
  /* ---------------------------------------------------------------- */

  private persist(): void {
    this.directories.syncTask(this.task);
    if (!this.task) return;
    try {
      const lock = acquireLock(this.store.paths, this.now());
      try {
        this.store.save(this.task, this.now());
      } finally {
        lock.release();
      }
    } catch (error) {
      this.trace.write({ kind: "error", message: "state persist failed", data: { error: (error as Error).message } }, this.now());
    }
  }

  private addEvidence(record: EvidenceRecord): void {
    if (!this.task) {
      this.trace.write({ kind: this.kindForTrace(record), message: record.summary, data: { kind: record.kind, exitCode: record.exitCode } }, this.now());
      return;
    }
    this.task = {
      ...this.task,
      evidence: [...this.task.evidence, record].slice(-100),
      version: this.task.version + 1,
      updatedAt: this.now().toISOString(),
    };
    this.trace.write({ kind: this.kindForTrace(record), message: record.summary, data: { kind: record.kind, exitCode: record.exitCode } }, this.now());
    this.persist();
  }

  private kindForTrace(record: EvidenceRecord): "gate" | "tool" {
    return record.kind === "test" || record.kind === "lint" || record.kind === "build" || record.kind === "typecheck" ? "gate" : "tool";
  }

  private updateStatus(): void {
    const ctx = this.context;
    if (!ctx || ctx.mode !== "tui") return;
    if (this.disabled) {
      ctx.ui.setStatus(STATUS_KEY, "disabled");
      return;
    }
    const parts: string[] = [this.sessionMode === "auto" || !this.sessionMode ? (this.route?.mode ?? this.config.mode) : this.sessionMode];
    if (this.task) parts.push(this.task.status);
    if (this.lastGates) parts.push(`gates:${this.lastGates.decision}`);
    const budget = evaluateBudget(this.task?.usage ?? { steps: 0, repairAttempts: 0, reviewAttempts: 0, milestones: 0, delegations: 0 }, this.config.limits, this.now());
    const used = budget.statuses.find((status) => status.counter === "steps");
    if (used) parts.push(`steps:${used.used}/${used.limit}`);
    ctx.ui.setStatus(STATUS_KEY, `harness ${parts.join(" · ")}`.slice(0, 80));
  }

  /* ---------------------------------------------------------------- */
  /* Read-only accessors (used by commands and tests)                  */
  /* ---------------------------------------------------------------- */

  getCurrentTask(): TaskRecord | undefined {
    return this.task;
  }

  getLastGates(): GateEvaluation | undefined {
    return this.lastGates;
  }

  getConfig(): HarnessConfig {
    return this.config;
  }

  getCapabilities(): CapabilityReport {
    return this.capabilities;
  }

  getRoute(): RouteDecision | undefined {
    return this.route;
  }

  isDisabled(): boolean {
    return this.disabled;
  }

  getAppliedProfile(): string | undefined {
    return this.appliedProfile;
  }

  /** Test hook: replace the task record (does not persist). */
  setTaskForTesting(record: TaskRecord | undefined): void {
    this.task = record;
    this.directories.syncTask(record);
  }

  /** Test hook: run gate evaluation without a live agent run. */
  async evaluateForTesting(): Promise<GateEvaluation | undefined> {
    await this.refreshGates();
    return this.lastGates;
  }

  /** Test hook: collect the same inputs gates use. */
  async gateInputsForTesting(): Promise<GateInputs> {
    return this.collectGateInputs();
  }

  /** Test hook: read the checkpoint that would be written. */
  checkpointForTesting(): string | undefined {
    return this.writeCheckpoint("test checkpoint");
  }
}

/** `/harness mode` prefix support, e.g. "#quick explain this". */
export function extractModePrefix(prompt: string): HarnessMode | undefined {
  const match = /^\s*#(quick|standard|complex|autonomous)\b/i.exec(prompt);
  if (!match) return undefined;
  const mode = (match[1] ?? "").toLowerCase();
  return mode === "quick" || mode === "standard" || mode === "complex" || mode === "autonomous" ? mode : undefined;
}


/** Doctor status for the config layer, without nested ternaries. */
function configStatus(loaded: LoadedConfig): "ok" | "warn" | "fail" {
  if (loaded.fatal) return "fail";
  return loaded.issues.length > 0 ? "warn" : "ok";
}
