/**
 * Configuration: declarative schema, strict validation, layered merge.
 *
 * Precedence (lowest → highest): built-in defaults < user config < project
 * override < session overrides. Safety-relevant values are *floors*: a higher
 * layer can tighten them, never relax them. That is enforced here, not by
 * convention, so a malicious project file cannot widen permissions.
 *
 * Pure module: no filesystem access. Callers pass parsed objects (see
 * `adapters/config-files.ts` for I/O).
 */

export type HarnessMode = "auto" | "quick" | "standard" | "complex" | "autonomous";
export type ConcreteMode = Exclude<HarnessMode, "auto">;
export type ModelAlias = "fast" | "balanced" | "strong" | "review";
export type ToolSelector = string;

export interface ToolProfile {
  include: ToolSelector[];
  exclude: ToolSelector[];
}

export interface HarnessLimits {
  maxParallelAgents: number;
  maxDelegationDepth: number;
  maxSteps: number;
  maxMilestones: number;
  maxRepairAttempts: number;
  maxReviewAttempts: number;
  maxWallTimeMinutes: number;
}

export interface HarnessConfig {
  schemaVersion: number;
  enabled: boolean;
  mode: HarnessMode;
  limits: HarnessLimits;
  routing: {
    default: ConcreteMode;
    autoAutonomous: boolean;
  };
  models: Record<ModelAlias, string | null>;
  tools: {
    profiles: Record<string, ToolProfile>;
    unknownToolPolicy: "inherit-main-only" | "deny";
  };
  context: {
    checkpointAtRatio: number;
    recommendCompactionAtRatio: number;
    inheritSubagentContext: boolean;
  };
  verification: {
    requireEvidence: boolean;
    requireReviewForComplex: boolean;
    failOnUnresolvedHighSeverity: boolean;
  };
  safety: {
    approveDestructive: boolean;
    approveRemoteWrites: boolean;
    approveProviderChanges: boolean;
    requireIsolatedParallelWrites: boolean;
    nonInteractivePolicy: "deny-destructive" | "deny-all-writes";
    /**
     * Hand bash/powershell allow/ask/deny to Pi's own permission layer
     * (`pi-guard`). The harness still classifies commands and records the risk
     * as evidence, but never asks or blocks on its own. Default false.
     */
    deferCommandsToPi: boolean;
    /**
     * Hand read-path scope to Pi's own permission layer. The harness still
     * refuses credential/secret files and explicit excluded paths, but does
     * not require reads to stay inside the project. Writes are unaffected.
     * Default false.
     */
    deferReadPathsToPi: boolean;
  };
  telemetry: {
    localOnly: true;
    includePrompts: boolean;
    includeToolOutputs: boolean;
    retentionDays: number;
  };
}

export const HARNESS_MODES: readonly HarnessMode[] = ["auto", "quick", "standard", "complex", "autonomous"];
export const CONCRETE_MODES: readonly ConcreteMode[] = ["quick", "standard", "complex", "autonomous"];
export const MODEL_ALIASES: readonly ModelAlias[] = ["fast", "balanced", "strong", "review"];

export const DEFAULT_CONFIG: HarnessConfig = {
  schemaVersion: 1,
  enabled: true,
  mode: "auto",
  limits: {
    maxParallelAgents: 3,
    maxDelegationDepth: 1,
    maxSteps: 30,
    maxMilestones: 5,
    maxRepairAttempts: 2,
    maxReviewAttempts: 3,
    maxWallTimeMinutes: 60,
  },
  routing: { default: "standard", autoAutonomous: false },
  models: { fast: null, balanced: null, strong: null, review: null },
  tools: {
    profiles: {
      default: { include: ["*"], exclude: [] },
      scout: { include: ["read", "grep", "find", "ls", "subagents_list"], exclude: [] },
      planner: { include: ["read", "grep", "find", "ls", "subagents_list"], exclude: [] },
      reviewer: { include: ["read", "grep", "find", "ls", "lens_diagnostics"], exclude: [] },
    },
    unknownToolPolicy: "inherit-main-only",
  },
  context: {
    checkpointAtRatio: 0.6,
    recommendCompactionAtRatio: 0.75,
    inheritSubagentContext: false,
  },
  verification: {
    requireEvidence: true,
    requireReviewForComplex: true,
    failOnUnresolvedHighSeverity: true,
  },
  safety: {
    approveDestructive: true,
    approveRemoteWrites: true,
    approveProviderChanges: true,
    requireIsolatedParallelWrites: true,
    nonInteractivePolicy: "deny-destructive",
    deferCommandsToPi: false,
    deferReadPathsToPi: false,
  },
  telemetry: {
    localOnly: true,
    includePrompts: false,
    includeToolOutputs: false,
    retentionDays: 14,
  },
};

/* ------------------------------------------------------------------ */
/* Declarative schema                                                  */
/* ------------------------------------------------------------------ */

export type FieldSpec =
  | { kind: "bool" }
  | { kind: "int"; min: number; max: number }
  | { kind: "ratio" }
  | { kind: "const"; value: string | number | boolean }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "nullableString" }
  | { kind: "record"; values: FieldSpec }
  | { kind: "object"; fields: Record<string, FieldSpec> };

const MODEL_FIELD: FieldSpec = { kind: "nullableString" };

/** String arrays (tool selectors, glob patterns). */
const STRING_ARRAY: FieldSpec = { kind: "record", values: { kind: "const", value: "*" } };

export const CONFIG_SCHEMA: FieldSpec = {
  kind: "object",
  fields: {
    schemaVersion: { kind: "const", value: 1 },
    enabled: { kind: "bool" },
    mode: { kind: "enum", values: HARNESS_MODES },
    limits: {
      kind: "object",
      fields: {
        maxParallelAgents: { kind: "int", min: 1, max: 8 },
        maxDelegationDepth: { kind: "int", min: 0, max: 2 },
        maxSteps: { kind: "int", min: 1, max: 200 },
        maxMilestones: { kind: "int", min: 1, max: 20 },
        maxRepairAttempts: { kind: "int", min: 0, max: 10 },
        maxReviewAttempts: { kind: "int", min: 1, max: 10 },
        maxWallTimeMinutes: { kind: "int", min: 1, max: 1440 },
      },
    },
    routing: {
      kind: "object",
      fields: {
        default: { kind: "enum", values: CONCRETE_MODES },
        autoAutonomous: { kind: "bool" },
      },
    },
    models: {
      kind: "object",
      fields: { fast: MODEL_FIELD, balanced: MODEL_FIELD, strong: MODEL_FIELD, review: MODEL_FIELD },
    },
    tools: {
      kind: "object",
      fields: {
        profiles: {
          kind: "object",
          fields: {
            // Any profile name is allowed; each value must be a {include,exclude} object.
            "*": {
              kind: "object",
              fields: { include: STRING_ARRAY, exclude: STRING_ARRAY },
            },
          },
        },
        unknownToolPolicy: { kind: "enum", values: ["inherit-main-only", "deny"] },
      },
    },
    context: {
      kind: "object",
      fields: {
        checkpointAtRatio: { kind: "ratio" },
        recommendCompactionAtRatio: { kind: "ratio" },
        inheritSubagentContext: { kind: "bool" },
      },
    },
    verification: {
      kind: "object",
      fields: {
        requireEvidence: { kind: "bool" },
        requireReviewForComplex: { kind: "bool" },
        failOnUnresolvedHighSeverity: { kind: "bool" },
      },
    },
    safety: {
      kind: "object",
      fields: {
        approveDestructive: { kind: "bool" },
        approveRemoteWrites: { kind: "bool" },
        approveProviderChanges: { kind: "bool" },
        requireIsolatedParallelWrites: { kind: "bool" },
        nonInteractivePolicy: { kind: "enum", values: ["deny-destructive", "deny-all-writes"] },
        deferCommandsToPi: { kind: "bool" },
        deferReadPathsToPi: { kind: "bool" },
      },
    },
    telemetry: {
      kind: "object",
      fields: {
        localOnly: { kind: "const", value: true },
        includePrompts: { kind: "bool" },
        includeToolOutputs: { kind: "bool" },
        retentionDays: { kind: "int", min: 1, max: 365 },
      },
    },
  },
};

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export type IssueSeverity = "error" | "warning";

export interface ConfigIssue {
  path: string;
  message: string;
  severity: IssueSeverity;
}

type JsonNode = string | number | boolean | null | JsonNode[] | { [key: string]: JsonNode };

function isPlainRecord(value: JsonNode): value is { [key: string]: JsonNode } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: JsonNode): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function describe(value: JsonNode): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function validateField(value: JsonNode, spec: FieldSpec, path: string, issues: ConfigIssue[]): void {
  const fail = (message: string): void => {
    issues.push({ path, message, severity: "error" });
  };

  switch (spec.kind) {
    case "bool":
      if (typeof value !== "boolean") fail(`expected boolean, got ${describe(value)}`);
      return;
    case "int":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        fail(`expected integer, got ${describe(value)}`);
        return;
      }
      if (value < spec.min || value > spec.max) fail(`expected ${spec.min}..${spec.max}, got ${value}`);
      return;
    case "ratio":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        fail(`expected number, got ${describe(value)}`);
        return;
      }
      if (value <= 0 || value >= 1) fail(`expected ratio in (0,1), got ${value}`);
      return;
    case "const":
      if (value !== spec.value) fail(`expected ${JSON.stringify(spec.value)}, got ${JSON.stringify(value)}`);
      return;
    case "enum":
      // Empty enum = "any string" (free-form selector values).
      if (spec.values.length === 0) {
        if (typeof value !== "string") fail(`expected string, got ${describe(value)}`);
        return;
      }
      if (typeof value !== "string" || !spec.values.includes(value)) {
        fail(`expected one of ${spec.values.join(", ")}, got ${JSON.stringify(value)}`);
      }
      return;
    case "nullableString":
      if (value !== null && typeof value !== "string") fail(`expected string or null, got ${describe(value)}`);
      return;
    case "record": {
      // Accept both `string[]` (tool selectors) and arrays of arbitrary spec values.
      if (Array.isArray(value)) {
        if (spec.values.kind === "const") {
          if (!isStringArray(value)) fail("expected string array");
          return;
        }
        for (const [index, item] of value.entries()) {
          validateField(item, spec.values, `${path}[${index}]`, issues);
        }
        return;
      }
      fail(`expected array, got ${describe(value)}`);
      return;
    }
    case "object": {
      if (!isPlainRecord(value)) {
        fail(`expected object, got ${describe(value)}`);
        return;
      }
      const wildcard = spec.fields["*"];
      const declared = Object.keys(spec.fields).filter((key) => key !== "*");
      for (const [key, child] of Object.entries(value)) {
        const childSpec = spec.fields[key] ?? wildcard;
        if (!childSpec) {
          fail(`unknown key "${key}"`);
          continue;
        }
        validateField(child, childSpec, path ? `${path}.${key}` : key, issues);
      }
      if (wildcard) {
        for (const key of declared) {
          if (spec.fields[key] && !(key in value)) {
            // Declared-but-absent keys are fine: defaults fill them in.
          }
        }
      }
      return;
    }
  }
}

/** Validate a raw config layer. Unknown keys and wrong types are errors. */
export function validateConfig(value: JsonNode, path = ""): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  validateField(value, CONFIG_SCHEMA, path, issues);
  return issues;
}

/* ------------------------------------------------------------------ */
/* Merge                                                               */
/* ------------------------------------------------------------------ */

export interface ConfigLayer {
  name: string;
  /** Already JSON-parsed content; `undefined` means "layer not present". */
  value: JsonNode | undefined;
}

export interface MergeResult {
  config: HarnessConfig;
  issues: ConfigIssue[];
  /** Dotted paths that were overridden, with the winning layer name. */
  applied: Record<string, string>;
}

/** Keys whose boolean must only ever become more restrictive (true wins). */
const OR_BOOLEANS = new Set([
  "safety.approveDestructive",
  "safety.approveRemoteWrites",
  "safety.approveProviderChanges",
  "safety.requireIsolatedParallelWrites",
  "verification.requireEvidence",
  "verification.requireReviewForComplex",
  "verification.failOnUnresolvedHighSeverity",
]);

/** Keys whose boolean must only ever become more private (false wins). */
const AND_BOOLEANS = new Set([
  "telemetry.includePrompts",
  "telemetry.includeToolOutputs",
]);

/**
 * Opt-in booleans: the *user* layer may enable them, but project and session
 * layers may only keep them off. This prevents a repository from silently
 * turning on autonomous execution or subagent context sharing.
 */
const USER_OPT_IN_BOOLEANS = new Set([
  "routing.autoAutonomous",
  "context.inheritSubagentContext",
  // Deferring to Pi's own permission layer is a policy *ownership* choice, so
  // only the user layer may enable it; a repository cannot hand its own
  // commands to a layer the user cannot see.
  "safety.deferCommandsToPi",
  "safety.deferReadPathsToPi",
]);

/** Numeric keys capped downward by later layers. */
const MIN_NUMBERS = new Set([
  "limits.maxParallelAgents",
  "limits.maxDelegationDepth",
  "limits.maxSteps",
  "limits.maxMilestones",
  "limits.maxRepairAttempts",
  "limits.maxReviewAttempts",
  "limits.maxWallTimeMinutes",
  "telemetry.retentionDays",
]);

type Draft = { [key: string]: Draft | JsonNode };

function isDraft(value: Draft | JsonNode): value is Draft {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(config: HarnessConfig): Draft {
  return JSON.parse(JSON.stringify(config)) as Draft;
}

function joinPath(prefix: string, key: string): string {
  return prefix ? `${prefix}.${key}` : key;
}

function mergeInto(
  target: Draft,
  source: Draft,
  prefix: string,
  applied: Record<string, string>,
  layerName: string,
  issues: ConfigIssue[],
): void {
  for (const [key, rawValue] of Object.entries(source)) {
    const path = joinPath(prefix, key);
    const current = target[key];

    if (isDraft(rawValue) && current !== undefined && isDraft(current)) {
      mergeInto(current, rawValue, path, applied, layerName, issues);
      continue;
    }

    // Tool profiles merge per profile name, and include/exclude arrays replace.
    if (isDraft(rawValue) && current === undefined) {
      target[key] = rawValue;
      applied[path] = layerName;
      continue;
    }

    if (OR_BOOLEANS.has(path)) {
      if (typeof rawValue !== "boolean") continue;
      const existing = typeof current === "boolean" ? current : false;
      target[key] = existing || rawValue;
      applied[path] = layerName;
      continue;
    }
    if (AND_BOOLEANS.has(path)) {
      if (typeof rawValue !== "boolean") continue;
      const existing = typeof current === "boolean" ? current : true;
      target[key] = existing && rawValue;
      applied[path] = layerName;
      continue;
    }
    if (USER_OPT_IN_BOOLEANS.has(path)) {
      if (typeof rawValue !== "boolean") continue;
      if (layerName === "user") {
        // Record the winning layer only when the value actually changes, so
        // `/harness config` does not claim an override that did nothing.
        if (target[key] !== rawValue) applied[path] = layerName;
        target[key] = rawValue;
      } else {
        const existing = typeof current === "boolean" ? current : false;
        const next = existing && rawValue;
        if (existing !== next) applied[path] = layerName;
        target[key] = next;
      }
      continue;
    }
    if (MIN_NUMBERS.has(path)) {
      if (typeof rawValue !== "number") continue;
      const existing = typeof current === "number" ? current : rawValue;
      target[key] = Math.min(existing, rawValue);
      applied[path] = layerName;
      continue;
    }
    if (path === "safety.nonInteractivePolicy") {
      // "deny-all-writes" is stricter than "deny-destructive".
      const existing = target[key];
      target[key] = existing === "deny-all-writes" || rawValue === "deny-all-writes" ? "deny-all-writes" : "deny-destructive";
      applied[path] = layerName;
      continue;
    }
    if (path === "telemetry.localOnly") {
      // Cannot be turned off at any layer.
      target[key] = true;
      continue;
    }

    target[key] = rawValue;
    applied[path] = layerName;
  }
  void issues;
}

/**
 * Merge layers into an effective config.
 *
 * Every layer is validated first. Invalid layers are reported and *skipped*
 * (the caller decides whether that is fatal — `loadHarnessConfig` treats any
 * error as fatal for automation but still returns the safe defaults).
 */
export function mergeConfigLayers(layers: readonly ConfigLayer[]): MergeResult {
  const issues: ConfigIssue[] = [];
  const draft = clone(DEFAULT_CONFIG);
  const applied: Record<string, string> = {};

  for (const layer of layers) {
    if (layer.value === undefined) continue;
    const layerIssues = validateConfig(layer.value, "");
    for (const issue of layerIssues) {
      issues.push({
        ...issue,
        path: issue.path ? `${issue.path}` : issue.path,
        message: `[${layer.name}] ${issue.message}`,
      });
    }
    if (layerIssues.some((issue) => issue.severity === "error")) continue;
    if (!isPlainRecord(layer.value)) {
      issues.push({ path: "", message: `[${layer.name}] expected top-level object`, severity: "error" });
      continue;
    }
    mergeInto(draft, layer.value as Draft, "", applied, layer.name, issues);
  }

  // Post-merge invariants.
  if (draft.context && isDraft(draft.context)) {
    const checkpoint = draft.context.checkpointAtRatio;
    const compact = draft.context.recommendCompactionAtRatio;
    if (typeof checkpoint === "number" && typeof compact === "number" && checkpoint >= compact) {
      issues.push({
        path: "context.checkpointAtRatio",
        message: "checkpointAtRatio must be lower than recommendCompactionAtRatio",
        severity: "error",
      });
    }
  }

  // SAFETY: every layer was validated against CONFIG_SCHEMA above, and the
  // draft started as a structured clone of DEFAULT_CONFIG, so the merged tree
  // has exactly the HarnessConfig shape. Unknown keys are rejected by the
  // validator before they reach the draft.
  const config = draft as unknown as HarnessConfig;
  return { config, issues, applied };
}
