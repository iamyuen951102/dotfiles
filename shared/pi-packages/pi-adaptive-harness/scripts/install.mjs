#!/usr/bin/env node
/**
 * Install a standalone runtime as a local Pi package.
 *
 *   node scripts/install.mjs            # dry run (default)
 *   node scripts/install.mjs --apply    # actually install
 *   node scripts/install.mjs --apply --no-agents
 *
 * What it changes:
 *   1. stages a verified standalone copy and registers it with Pi, migrating
 *      the current checkout registration if present;
 *   2. copies the role templates that are *missing* from <agentDir>/agents/
 *      (architect, documenter) — existing roles are never overwritten;
 *   3. writes <agentDir>/adaptive-harness/config.json from
 *      `config/global.example.json` when the user has no harness config yet —
 *      an existing user config always wins, and is backed up first;
 *   4. writes an install manifest with hashes so uninstall can be precise.
 *
 * It never touches auth.json, models, other packages, guard rules, or the
 * project directory. Permission rules stay owned by `settings.json → guard`.
 */

import fs from "node:fs";
import path from "node:path";

import {
  PACKAGE_NAME,
  PACKAGE_ROOT,
  backupFile,
  ensureDir,
  hasFlag,
  log,
  runtimeRoot,
  readJson,
  resolveAgentDir,
  resolveDataDir,
  runVersion,
  section,
  sha256,
  writeJson,
} from "./lib.mjs";

import { deploy, planRuntime, register, registrationPlan } from "./runtime-copy.mjs";

const apply = hasFlag("--apply");
const withAgents = !hasFlag("--no-agents");
const agentDir = resolveAgentDir();
const dataDir = resolveDataDir();
const target = runtimeRoot(agentDir);
const settingsFile = path.join(agentDir, "settings.json");
const manifestFile = path.join(dataDir, "install-manifest.json");
const userConfigFile = path.join(dataDir, "config.json");
const userConfigSource = path.join(PACKAGE_ROOT, "config", "global.example.json");

log(`pi-adaptive-harness installer — ${apply ? "APPLY" : "DRY RUN"}`);
log(`package:    ${PACKAGE_ROOT}`);
log(`agent dir:  ${agentDir}`);
log(`data dir:   ${dataDir}`);

if (!fs.existsSync(path.join(PACKAGE_ROOT, "package.json"))) {
  log("\nERROR: package.json not found; run from the repository root.");
  process.exit(1);
}

const pkg = readJson(path.join(PACKAGE_ROOT, "package.json"));
const piVersion = runVersion();
section("environment");
log(`name/version: ${pkg?.name}@${pkg?.version}`);
log(`pi version:   ${piVersion ?? "UNKNOWN (pi not on PATH)"}`);
log(`node version: ${process.version}`);

if (pkg.name !== PACKAGE_NAME || Object.keys(pkg.dependencies ?? {}).length) {
  throw new Error("Expected the zero-dependency harness package");
}
const previous = readJson(manifestFile);
const settings = readJson(settingsFile) ?? {};
const registration = registrationPlan(agentDir, target, settings);
const plan = planRuntime(target, previous);
section("install plan");
log(`1. ${plan.action} ${Object.keys(plan.hashes).length} files at ${target}`);
if (registration.install) log(`   pi install "${target}"`);
if (registration.migrate) log(`   detach legacy registration via pi remove "${PACKAGE_ROOT}" (keep checkout)`);

const agentTemplates = withAgents ? listAgentTemplates() : [];
const agentPlan = agentTemplates.map((template) => {
  const target = path.join(agentDir, "agents", path.basename(template));
  return { template, target, exists: fs.existsSync(target), hash: sha256(fs.readFileSync(template)) };
});
for (const item of agentPlan) {
  log(`2. agent role ${path.basename(item.target)}: ${item.exists ? "exists (kept)" : "would be created"}`);
}

const userConfigExists = fs.existsSync(userConfigFile);
// Deferral is only safe when something else actually decides. Detect the guard
// block in settings.json (read-only) before shipping `true` for a fresh config.
const guardBlock = settings?.guard;
const permissionLayer = Boolean(guardBlock && guardBlock.enabled === true && typeof guardBlock.rules === "object" && guardBlock.rules !== null);
log(
  `3. user config ${userConfigFile}: ${userConfigExists ? "exists (kept — edit it directly)" : `would be created from config/global.example.json (deferral ${permissionLayer ? "enabled" : "DISABLED — no guard block in settings.json"})`}`,
);

const backupDir = path.join(dataDir, "backups");
section("backups");
log(fs.existsSync(settingsFile) ? `settings.json -> ${path.join(backupDir, "settings.json.bak-*")}` : "settings.json does not exist yet");

if (!apply) {
  section("dry run");
  log("No changes made. Re-run with --apply to install.");
  log("Rollback: node scripts/uninstall.mjs --apply");
  process.exit(0);
}

section("applying");

const backup = backupFile(settingsFile, backupDir);
if (backup) log(`backed up settings.json -> ${backup.path}`);

if (!piVersion) throw new Error("Pi CLI not available");
const createdAgents = [...(previous?.createdAgents ?? [])];
let createdConfig = previous?.createdConfig ?? null;
const manifest = {
  schemaVersion: 2,
  packageName: PACKAGE_NAME,
  packageRoot: target,
  installedAt: new Date().toISOString(),
  piVersion,
  settingsBackup: backup?.path ?? null,
  settingsSha256Before: backup?.sha256 ?? null,
  createdAgents,
  runtimeFiles: plan.hashes,
};
backupFile(manifestFile, backupDir);
deploy(target, plan, previous);
// Record ownership before invoking Pi so an interrupted registration is retryable.
writeJson(manifestFile, { ...manifest, createdConfig });
register(agentDir, target, registration);

if (withAgents) {
  ensureDir(path.join(agentDir, "agents"));
  for (const item of agentPlan) {
    if (item.exists) continue;
    fs.copyFileSync(item.template, item.target, fs.constants.COPYFILE_EXCL);
    createdAgents.push({ file: item.target, sha256: item.hash });
    log(`created agent role ${item.target}`);
  }
}

// The user (global) config layer. Never overwrite an existing one: it may hold
// the user's own limits and model aliases.
if (userConfigExists) {
  log(`kept existing user config ${userConfigFile}`);
} else if (fs.existsSync(userConfigSource)) {
  const example = readJson(userConfigSource) ?? {};
  // Fail closed: only hand permission decisions to Pi when a guard block is
  // actually present. Otherwise keep the harness enforcing its own policy.
  const value = permissionLayer
    ? example
    : { ...example, safety: { ...(example.safety ?? {}), deferCommandsToPi: false, deferReadPathsToPi: false } };
  const content = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  ensureDir(dataDir);
  fs.writeFileSync(userConfigFile, content, { mode: 0o600, flag: "wx" });
  createdConfig = { file: userConfigFile, sha256: sha256(content) };
  log(`created user config ${userConfigFile}${permissionLayer ? " (deferral enabled: guard detected)" : " (deferral disabled: no guard detected)"}`);
} else {
  log(`WARNING: ${userConfigSource} is missing; no user config written (defaults apply)`);
}

writeJson(manifestFile, { ...manifest, createdConfig });

section("verification");
log(`✓ standalone package registered: ${target}`);
log(fs.existsSync(userConfigFile) ? `✓ user config at ${userConfigFile}` : "⚠ no user config (built-in defaults apply)");
log(`manifest: ${manifestFile}`);
log("\nNext steps:");
log("  1. start a NEW pi session (extensions load at startup)");
log("  2. run /harness doctor — check the `commands:` and `read paths:` policy lines");
log("  3. run /harness status");
log("\nPermission rules are NOT touched: settings.json -> guard stays the authority.");
log("\nIf anything looks wrong: node scripts/uninstall.mjs --apply");

function listAgentTemplates() {
  const dir = path.join(PACKAGE_ROOT, "resources", "agents");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => path.join(dir, name));
}

