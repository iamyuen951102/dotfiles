#!/usr/bin/env node
/**
 * Uninstall the harness.
 *
 *   node scripts/uninstall.mjs            # dry run (default)
 *   node scripts/uninstall.mjs --apply    # actually uninstall
 *   node scripts/uninstall.mjs --apply --purge-data
 *
 * Safety rules:
 *   - only removes files listed in the install manifest whose hash still
 *     matches (a file the user edited is kept and reported);
 *   - removes only this package's entry from settings.json via `pi remove`;
 *   - leaves `settings.json -> guard` (the user's permission rules) alone;
 *   - never touches other packages, models, auth, sessions, or the project;
 *   - task state and traces are kept unless --purge-data is given.
 */

import fs from "node:fs";
import path from "node:path";

import {
  PACKAGE_NAME,
  PACKAGE_ROOT,
  backupFile,
  hasFlag,
  log,
  readJson,
  findThisPackage,
  resolveAgentDir,
  resolveDataDir,
  runtimeRoot,
  runPi,
  section,
  sha256,
} from "./lib.mjs";

import { unchangedRuntime } from "./runtime-copy.mjs";

const apply = hasFlag("--apply");
const purgeData = hasFlag("--purge-data");
const agentDir = resolveAgentDir();
const dataDir = resolveDataDir();
const settingsFile = path.join(agentDir, "settings.json");
const manifestFile = path.join(dataDir, "install-manifest.json");

log(`pi-adaptive-harness uninstaller — ${apply ? "APPLY" : "DRY RUN"}`);
log(`package:    ${PACKAGE_ROOT}`);
log(`agent dir:  ${agentDir}`);

const manifest = readJson(manifestFile);
const target = runtimeRoot(agentDir);
const standalone = manifest?.packageRoot === target && manifest?.schemaVersion === 2;
const root = standalone ? target : PACKAGE_ROOT;
const registeredEntry = findThisPackage(agentDir, root);
const hasCopy = standalone && fs.existsSync(target);
const removeCopy = hasCopy && unchangedRuntime(target, manifest);
const registered = registeredEntry !== undefined;

section("uninstall plan");
log(`1. ${registered ? `pi remove "${registeredEntry}"` : "package not registered (nothing to remove)"}`);

if (hasCopy) log(`${removeCopy ? "delete verified runtime" : "keep modified runtime"} ${target}`);
const removable = [];
const kept = [];
for (const entry of manifest?.createdAgents ?? []) {
  if (path.dirname(entry.file) !== path.join(agentDir, "agents") || !entry.file.endsWith(".md")) {
    throw new Error("Invalid managed role path");
  }
  if (!fs.existsSync(entry.file)) continue;
  const current = sha256(fs.readFileSync(entry.file));
  if (current === entry.sha256) removable.push(entry.file);
  else kept.push(entry.file);
}
for (const file of removable) log(`2. delete managed agent role ${file}`);
for (const file of kept) log(`2. keep ${file} (modified since install)`);

// The user config is only removed when it is still byte-identical to what the
// installer wrote; a config the user edited is theirs and is kept.
const createdConfig = manifest?.createdConfig;
let removableConfig;
let keptConfig;
if (createdConfig?.file && fs.existsSync(createdConfig.file)) {
  if (createdConfig.file !== path.join(dataDir, "config.json")) throw new Error("Invalid managed config path");
  const current = sha256(fs.readFileSync(createdConfig.file));
  if (current === createdConfig.sha256) removableConfig = createdConfig.file;
  else keptConfig = createdConfig.file;
}
if (removableConfig) log(`3. delete managed user config ${removableConfig}`);
if (keptConfig) log(`3. keep ${keptConfig} (modified since install; delete it yourself if unwanted)`);

section("data");
if (purgeData) {
  log(`delete task data, checkpoints and traces under ${dataDir}`);
} else {
  log(`keep task data under ${dataDir} (use --purge-data to delete)`);
}

if (!apply) {
  section("dry run");
  log("No changes made. Re-run with --apply to uninstall.");
  process.exit(0);
}

section("applying");
const backupDir = path.join(dataDir, "backups");
const backup = backupFile(settingsFile, backupDir);
if (backup) log(`backed up settings.json -> ${backup.path}`);

if (registered) {
  const result = runPi(["remove", root], { inherit: true });
  if (result.code !== 0 || findThisPackage(agentDir, root)) {
    throw new Error(`pi remove failed; keeping managed files. Check ${backup?.path ?? "your backup"}.`);
  }
} else {
  log("nothing to remove");
}

for (const file of removable) {
  fs.rmSync(file, { force: true });
  log(`deleted ${file}`);
}
for (const file of kept) log(`kept (modified) ${file}`);
if (removableConfig) {
  fs.rmSync(removableConfig, { force: true });
  log(`deleted ${removableConfig}`);
}
if (keptConfig) log(`kept (modified) ${keptConfig}`);

if (removeCopy && unchangedRuntime(target, manifest)) {
  // Never recursively remove an installation containing local changes.
  const dirs = new Set([target]);
  for (const name of Object.keys(manifest.runtimeFiles)) {
    const file = path.join(target, name);
    fs.unlinkSync(file);
    for (let dir = path.dirname(file); dir !== target; dir = path.dirname(dir)) dirs.add(dir);
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try {
      fs.rmdirSync(dir);
    } catch (error) {
      if (!["EBUSY", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      log(`kept directory ${dir}`);
    }
  }
}

if (manifestFile && fs.existsSync(manifestFile)) {
  fs.rmSync(manifestFile, { force: true });
}

if (purgeData && fs.existsSync(dataDir)) {
  // Delete task data only. `backups/` (the settings.json rollback the next-steps
  // text points at) and a kept user config must survive a purge.
  for (const sub of ["state", "checkpoints", "traces"]) {
    const dir = path.join(dataDir, sub);
    if (!fs.existsSync(dir)) continue;
    fs.rmSync(dir, { recursive: true, force: true });
    log(`deleted ${dir}`);
  }
  const preserved = ["backups", keptConfig ? path.basename(keptConfig) : undefined].filter(
    (name) => name && fs.existsSync(path.join(dataDir, name)),
  );
  if (preserved.length > 0) log(`kept ${preserved.map((name) => path.join(dataDir, name)).join(", ")} (rollback material)`);
}

section("verification");
const remaining = findThisPackage(agentDir, root) !== undefined;
log(remaining ? "✗ package entry still present in settings.json" : "✓ package entry removed");
log("\nNext steps:");
log("  1. start a NEW pi session");
log("  2. confirm /harness is gone and your other extensions still load");
log(`  3. if settings.json is wrong, restore ${backup?.path ?? "(no backup)"}`);
log(`package name: ${PACKAGE_NAME}`);
