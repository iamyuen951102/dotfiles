/**
 * Filesystem layout for the harness.
 *
 * Everything lives under the Pi agent directory, never inside the user's
 * project:
 *
 *   <agentDir>/adaptive-harness/config.json        user config
 *   <agentDir>/adaptive-harness/state/<key>/*.json task state per project
 *   <agentDir>/adaptive-harness/checkpoints/       compaction checkpoints
 *   <agentDir>/adaptive-harness/traces/            redacted NDJSON traces
 *
 * Project override (custom convention, only read when the project is trusted):
 *   <cwd>/.pi/adaptive-harness.json
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { normalizePathForCompare } from "../core/redact.ts";
import type { ConfigIssue, ConfigLayer } from "../core/config.ts";
import { mergeConfigLayers, DEFAULT_CONFIG, type MergeResult } from "../core/config.ts";
import type { HarnessConfig } from "../core/config.ts";

export interface HarnessPaths {
  agentDir: string;
  dataDir: string;
  userConfig: string;
  projectConfig: string;
  stateDir: string;
  checkpointDir: string;
  traceDir: string;
}

export function resolveAgentDir(env: Record<string, string | undefined> = process.env, home: string = os.homedir()): string {
  const override = env.PI_CODING_AGENT_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(home, ".pi", "agent");
}

export function resolveHarnessPaths(cwd: string, env: Record<string, string | undefined> = process.env): HarnessPaths {
  const agentDir = resolveAgentDir(env);
  const dataDir = env.PI_HARNESS_HOME?.trim() ? path.resolve(env.PI_HARNESS_HOME) : path.join(agentDir, "adaptive-harness");
  return {
    agentDir,
    dataDir,
    userConfig: path.join(dataDir, "config.json"),
    projectConfig: path.join(cwd, ".pi", "adaptive-harness.json"),
    stateDir: path.join(dataDir, "state"),
    checkpointDir: path.join(dataDir, "checkpoints"),
    traceDir: path.join(dataDir, "traces"),
  };
}

export function projectKey(cwd: string): string {
  const normalized = normalizePathForCompare(path.resolve(cwd));
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function parseJson(raw: string, file: string): JsonValue {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
}

/** Read + parse a JSON file. Returns undefined when absent. Throws on invalid JSON. */
export function readJsonFile(file: string): JsonValue | undefined {
  if (!fs.existsSync(file)) return undefined;
  return parseJson(fs.readFileSync(file, "utf8"), file);
}

export interface LoadedConfig {
  config: HarnessConfig;
  merge: MergeResult;
  sources: { name: string; path: string; present: boolean }[];
  fatal: boolean;
  issues: ConfigIssue[];
}

/**
 * Load defaults → user → project.
 *
 * A project override is only consulted when `trusted` is true; an untrusted
 * project must not be able to steer the harness. Any validation error is fatal
 * (the caller disables automation but keeps Pi untouched).
 */
export function loadHarnessConfig(options: {
  cwd: string;
  trusted?: boolean;
  env?: Record<string, string | undefined>;
  sessionOverride?: Partial<HarnessConfig>;
}): LoadedConfig {
  const paths = resolveHarnessPaths(options.cwd, options.env ?? process.env);
  const issues: ConfigIssue[] = [];
  const layers: ConfigLayer[] = [{ name: "defaults", value: DEFAULT_CONFIG as never }];
  const sources: { name: string; path: string; present: boolean }[] = [
    { name: "user", path: paths.userConfig, present: false },
    { name: "project", path: paths.projectConfig, present: false },
  ];

  const readLayer = (name: string, file: string): boolean => {
    try {
      const value = readJsonFile(file);
      if (value === undefined) return false;
      layers.push({ name, value: value as never });
      return true;
    } catch (error) {
      issues.push({ path: file, message: `cannot parse ${name} config: ${(error as Error).message}`, severity: "error" });
      return false;
    }
  };

  const userPresent = readLayer("user", paths.userConfig);
  const projectAllowed = options.trusted ?? true;
  const projectPresent = projectAllowed ? readLayer("project", paths.projectConfig) : false;
  for (const source of sources) {
    if (source.name === "user") source.present = userPresent;
    if (source.name === "project") source.present = projectPresent;
  }

  if (options.sessionOverride) layers.push({ name: "session", value: options.sessionOverride as never });

  const merge = mergeConfigLayers(layers);
  issues.push(...merge.issues);
  const fatal = issues.some((issue) => issue.severity === "error");

  const config: HarnessConfig = fatal ? { ...DEFAULT_CONFIG, enabled: false } : merge.config;
  return { config, merge, sources, fatal, issues };
}

/** Atomic write: temp file in the same directory, then rename. */
export function writeFileAtomic(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Write a backup before a destructive config change. Returns the backup path. */
export function backupFile(file: string, stamp: string = new Date().toISOString().replace(/[:.]/g, "-")): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  const backup = `${file}.bak-${stamp}`;
  fs.copyFileSync(file, backup);
  try {
    fs.chmodSync(backup, 0o600);
  } catch {
    // chmod is best-effort on Windows.
  }
  return backup;
}
