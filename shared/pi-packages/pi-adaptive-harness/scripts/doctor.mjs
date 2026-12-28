#!/usr/bin/env node
/**
 * Standalone doctor: environment, config, capabilities and conflicts.
 *
 *   node scripts/doctor.mjs
 *   node scripts/doctor.mjs --json
 *
 * Read-only. It never starts a session, never calls a model, and never writes
 * unless a temp directory is needed for a writability probe (which it removes).
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  PACKAGE_ROOT,
  hasFlag,
  log,
  readPackages,
  findThisPackage,
  resolveAgentDir,
  resolveDataDir,
  runVersion,
  sha256,
  readIfExists,
} from "./lib.mjs";

const asJson = hasFlag("--json");
const agentDir = resolveAgentDir();
const dataDir = resolveDataDir();

const { loadHarnessConfig } = await import(pathToFileURL(path.join(PACKAGE_ROOT, "src/adapters/config-files.ts")).href);
const { detectProject } = await import(pathToFileURL(path.join(PACKAGE_ROOT, "src/adapters/project-detect.ts")).href);

const checks = [];
function check(name, status, detail) {
  checks.push({ name, status, detail });
}

check("node", "info", process.version);
check("platform", "info", `${process.platform} ${process.arch}`);
check("cwd", "info", process.cwd());

const piVersion = runVersion();
check("pi", piVersion ? "ok" : "warn", piVersion ?? "pi not found on PATH");

check("agent dir", fs.existsSync(agentDir) ? "ok" : "warn", agentDir);
check("data dir", writable(dataDir) ? "ok" : "fail", dataDir);

const settingsPath = path.join(agentDir, "settings.json");
if (fs.existsSync(settingsPath)) {
  const content = readIfExists(settingsPath) ?? "";
  check("settings.json", "ok", `${settingsPath} (sha256 ${sha256(content).slice(0, 16)}…)`);
} else {
  check("settings.json", "warn", "not found (Pi will create defaults)");
}

const packages = readPackages(agentDir);
check("packages", "info", packages.length === 0 ? "(none)" : packages.join(", "));
check(
  "harness package",
  findThisPackage(agentDir) ? "ok" : "warn",
  findThisPackage(agentDir) ? "registered" : "not registered (run scripts/install.mjs --apply)",
);

const loaded = loadHarnessConfig({ cwd: process.cwd(), trusted: true });
check("config", configStatus(loaded), loaded.fatal ? `${loaded.issues.length} error(s)` : "valid");
for (const issue of loaded.issues.slice(0, 5)) check(`config.${issue.path || "root"}`, issue.severity === "error" ? "fail" : "warn", issue.message);

const project = detectProject(process.cwd());
check("project", "info", `${project.kind} · tests=${project.detected.tests ?? "none"} · lint=${project.detected.lint ?? "none"}`);

const mux = detectMux();
check("multiplexer", mux ? "ok" : "warn", mux ?? "none (subagent delegation will fail at spawn)");

const agentRolesDir = path.join(agentDir, "agents");
const roles = fs.existsSync(agentRolesDir) ? fs.readdirSync(agentRolesDir).filter((name) => name.endsWith(".md")) : [];
check("agent roles", roles.length > 0 ? "ok" : "warn", roles.length > 0 ? roles.join(", ") : "none");

const extensionEntry = path.join(PACKAGE_ROOT, "extensions", "adaptive-harness.ts");
check("extension entry", fs.existsSync(extensionEntry) ? "ok" : "fail", extensionEntry);

const requiredFiles = [
  "src/core/config.ts",
  "src/core/router.ts",
  "src/core/state.ts",
  "src/core/policy.ts",
  "src/core/gates.ts",
  "src/runtime/harness.ts",
];
const missing = requiredFiles.filter((file) => !fs.existsSync(path.join(PACKAGE_ROOT, file)));
check("source files", missing.length === 0 ? "ok" : "fail", missing.length === 0 ? "all present" : `missing: ${missing.join(", ")}`);

if (asJson) {
  log(JSON.stringify({ checks, agentDir, dataDir, piVersion, packages }, null, 2));
} else {
  const icon = { ok: "✓", warn: "!", fail: "✗", info: "·" };
  log("pi-adaptive-harness doctor\n");
  for (const item of checks) log(`  ${icon[item.status]} ${item.name}: ${item.detail}`);
  const failures = checks.filter((item) => item.status === "fail");
  log(`\n${failures.length === 0 ? "no blocking problems found" : `${failures.length} blocking problem(s)`}`);
}

function configStatus(loaded) {
  if (loaded.fatal) return "fail";
  return loaded.issues.length > 0 ? "warn" : "ok";
}

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.probe-${process.pid}`);
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

function detectMux() {
  const pref = (process.env.PI_SUBAGENT_MUX ?? "").toLowerCase();
  if (["cmux", "tmux", "zellij", "wezterm"].includes(pref)) return pref;
  if (process.env.CMUX_SOCKET_PATH) return "cmux";
  if (process.env.TMUX) return "tmux";
  if (process.env.ZELLIJ) return "zellij";
  if (process.env.WEZTERM_UNIX_SOCKET) return "wezterm";
  return undefined;
}

