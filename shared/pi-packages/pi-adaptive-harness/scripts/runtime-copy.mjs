import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PACKAGE_NAME, PACKAGE_ROOT, findThisPackage, log, pointsAt, runPi, sha256 } from "./lib.mjs";

// Do not ship the working tree, node_modules, audit output, or user state.
const files = ["package.json", "README.md", "docs/operations.md"];
const trees = { config: [".json", ".md"], extensions: [".ts"], resources: [".md"], scripts: [".mjs"], src: [".ts"] };

function snapshot(root, source = false) {
  const hashes = Object.create(null);
  function visit(relative) {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`Refusing linked package path: ${file}`);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(relative ? `${relative}/${name}` : name);
    } else {
      if (!stat.isFile()) throw new Error(`Not a regular file: ${file}`);
      if (source && !files.includes(relative) && !trees[relative.split('/')[0]]?.includes(path.extname(file))) {
        throw new Error(`Unexpected runtime input: ${file}`);
      }
      hashes[relative] = sha256(fs.readFileSync(file));
    }
  }
  if (source) {
    if (fs.lstatSync(path.join(root, "docs")).isSymbolicLink()) throw new Error("Linked docs directory");
    for (const entry of [...files, ...Object.keys(trees)]) visit(entry);
    for (const name of ["extensions/adaptive-harness.ts", "src/runtime/register.ts", "scripts/uninstall.mjs", "config/global.example.json"]) {
      if (!hashes[name]) throw new Error(`Missing runtime input: ${name}`);
    }
  } else visit("");
  return { ...hashes };
}

export function unchangedRuntime(target, manifest) {
  return manifest?.packageName === PACKAGE_NAME && manifest.packageRoot === target &&
    isDeepStrictEqual(snapshot(target), manifest.runtimeFiles);
}

export function planRuntime(target, manifest) {
  const parent = path.dirname(target);
  if (fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Linked packages directory");
  const hashes = snapshot(PACKAGE_ROOT, true);
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing && !unchangedRuntime(target, manifest)) {
    throw new Error(`Unmanaged or modified runtime; refusing to replace ${target}`);
  }
  const action = !existing ? "install" : isDeepStrictEqual(hashes, manifest.runtimeFiles) ? "keep" : "upgrade";
  return { hashes, action };
}

// Stage on the same volume. An upgrade keeps the previous tree for recovery.
export function deploy(target, plan, manifest) {
  if (plan.action === "keep") return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const stage = fs.mkdtempSync(`${target}.stage-`);
  const previous = `${stage}.previous`;
  let moved = false;
  try {
    for (const name of Object.keys(plan.hashes)) {
      const dest = path.join(stage, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(PACKAGE_ROOT, name), dest, fs.constants.COPYFILE_EXCL);
    }
    if (!isDeepStrictEqual(snapshot(stage), plan.hashes)) throw new Error("Staged copy did not verify");
    if (plan.action === "upgrade") {
      if (!unchangedRuntime(target, manifest)) throw new Error("Runtime changed during upgrade");
      fs.renameSync(target, previous);
      moved = true;
      log(`previous runtime: ${previous}`);
    } else if (fs.existsSync(target)) throw new Error("Target appeared during installation");
    fs.renameSync(stage, target);
  } catch (err) {
    if (moved && !fs.existsSync(target)) fs.renameSync(previous, target);
    throw err;
  } finally {
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true });
  }
}

export function registrationPlan(agentDir, target, settings) {
  const entries = settings.packages ?? [];
  const matches = root => entries.filter(e => pointsAt(typeof e === "string" ? e : e.source, agentDir, root));
  const current = matches(target);
  const legacy = path.relative(target, PACKAGE_ROOT) ? matches(PACKAGE_ROOT) : [];
  if (current.length > 1 || legacy.length > 1 || (legacy.length && typeof legacy[0] !== "string")) {
    throw new Error("Resolve duplicate or filtered source registrations in Pi before migrating");
  }
  return { install: !current.length, migrate: !!legacy.length };
}

export function register(agentDir, target, plan) {
  // Use the documented Pi CLI only. Never remove the working source registration first.
  if (plan.install && runPi(["install", target], { inherit: true }).code !== 0) throw new Error("pi install failed");
  if (!findThisPackage(agentDir, target)) throw new Error("Pi did not register the runtime");
  if (plan.migrate) {
    try {
      const result = runPi(["remove", PACKAGE_ROOT], { inherit: true });
      if (result.code || findThisPackage(agentDir, PACKAGE_ROOT) || !findThisPackage(agentDir, target)) {
        throw new Error("Could not verify migration to the standalone registration");
      }
    } catch (err) {
      if (plan.install && findThisPackage(agentDir, PACKAGE_ROOT)) runPi(["remove", target], { inherit: true });
      throw err;
    }
  }
}
