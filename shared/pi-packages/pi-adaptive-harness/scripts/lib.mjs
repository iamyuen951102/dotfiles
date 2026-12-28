#!/usr/bin/env node
/**
 * Shared helpers for the install/uninstall/doctor scripts.
 *
 * Zero dependencies. Everything is explicit about what it would do: every
 * mutating script defaults to dry-run and requires `--apply`.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PACKAGE_NAME = "pi-adaptive-harness";

export function resolveAgentDir() {
  const override = (process.env.PI_CODING_AGENT_DIR ?? "").trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".pi", "agent");
}

export function resolveDataDir() {
  const override = (process.env.PI_HARNESS_HOME ?? "").trim();
  if (override) return path.resolve(override);
  return path.join(resolveAgentDir(), "adaptive-harness");
}

export function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

export function readIfExists(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  fs.renameSync(temp, file);
}

export function readJson(file) {
  const raw = readIfExists(file);
  if (raw === undefined) return undefined;
  return JSON.parse(raw);
}

export function hasFlag(flag) {
  return process.argv.includes(flag);
}

export function log(line = "") {
  process.stdout.write(`${line}\n`);
}

export function section(title) {
  log(`\n== ${title} ==`);
}

/**
 * Run `pi` with the given arguments. Returns { code, stdout, stderr }.
 *
 * On Windows the npm shim is `pi.cmd`, which Node refuses to exec directly
 * (EINVAL) for security reasons; it is invoked through `cmd.exe /c` with an
 * argument array. Reject cmd expansion and control characters, including in paths.
 */
export function runPi(args, options = {}) {
  if (process.platform === "win32" && args.some(arg => /[\r\n"&|<>^%!]/.test(arg))) {
    throw new Error("Unsafe command characters in Pi arguments");
  }
  const stdio = options.inherit ? "inherit" : "pipe";
  const execOpts = { encoding: "utf8", stdio, timeout: options.timeout ?? 120_000, env: { ...process.env, PI_OFFLINE: "1" } };
  try {
    const stdout =
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/s", "/c", "pi.cmd", ...args], execOpts)
        : execFileSync("pi", args, execOpts);
    return { code: 0, stdout: stdout ?? "", stderr: "" };
  } catch (error) {
    return {
      code: typeof error.status === "number" ? error.status : 1,
      stdout: typeof error.stdout === "string" ? error.stdout : "",
      stderr: typeof error.stderr === "string" ? error.stderr : String(error.message ?? error),
    };
  }
}

export function runVersion() {
  const result = runPi(["--version"], { timeout: 30_000 });
  return result.code === 0 ? result.stdout.trim() : undefined;
}

/**
 * Resolve a package entry from settings.json to an absolute path.
 * Relative local entries resolve from the settings file's directory (the agent
 * dir), not from the process cwd — Pi documents that behaviour.
 */
export function resolvePackageEntry(entry, agentDir) {
  if (entry.startsWith("npm:") || entry.startsWith("git:") || /^https?:/.test(entry)) return entry;
  const raw = entry.replace(/^file:/, "");
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(agentDir, raw);
}

/** Keep custom agent directories isolated from the user's real installation. */
export function runtimeRoot(agentDir) {
  const home = path.join(os.homedir(), ".pi");
  const base = path.relative(path.join(home, "agent"), agentDir) === "" ? home : agentDir;
  return path.join(base, "packages", PACKAGE_NAME);
}

export function pointsAt(entry, agentDir, root) {
  const resolved = resolvePackageEntry(entry, agentDir);
  return path.isAbsolute(resolved) && path.relative(root, resolved) === "";
}

export function findThisPackage(agentDir, root = runtimeRoot(agentDir)) {
  return readPackages(agentDir).find(entry => pointsAt(entry, agentDir, root));
}

/** Installed packages from settings.json, tolerant of the object form. */
export function readPackages(agentDir) {
  const settings = readJson(path.join(agentDir, "settings.json"));
  const packages = Array.isArray(settings?.packages) ? settings.packages : [];
  return packages.map((entry) => (typeof entry === "string" ? entry : entry?.source)).filter((value) => typeof value === "string");
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Back up a file before modifying it. Returns the backup path and the original
 * hash so a rollback can verify it is restoring the right content.
 */
export function backupFile(file, backupDir) {
  const content = readIfExists(file);
  if (content === undefined) return undefined;
  ensureDir(backupDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupDir, `${path.basename(file)}.bak-${stamp}`);
  fs.writeFileSync(backup, content, { mode: 0o600 });
  return { path: backup, sha256: sha256(content) };
}
