/**
 * Project inspection for quality gates.
 *
 * Reads manifest files only. It never executes a script and never installs
 * anything: the harness must not run `npm test` just because a script exists.
 * The agent runs commands through its normal bash tool, and those runs become
 * evidence.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { DetectedCommands } from "../core/gates.ts";
import { asObject, asStringMap } from "./json-value.ts";
import { readJsonFile, type JsonValue } from "./config-files.ts";

export interface ProjectProfile {
  kind: "node" | "python" | "rust" | "go" | "dotnet" | "java" | "unknown";
  detected: DetectedCommands;
  /** Scripts declared by the project, for trust review. */
  scripts: Record<string, string>;
  hasDocs: boolean;
}

export interface NodeManifest {
  scripts: Record<string, string>;
}

/** Decode the parts of package.json the harness cares about. */
export function decodeNodeManifest(value: JsonValue | undefined): NodeManifest | undefined {
  const object = asObject(value);
  if (!object) return undefined;
  return { scripts: asStringMap(object.scripts) };
}

function exists(file: string): boolean {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

function nodeCommands(scripts: Record<string, string>): DetectedCommands {
  const detected: DetectedCommands = {};
  if (scripts.test) detected.tests = "npm test";
  if (scripts.lint) detected.lint = "npm run lint";
  if (scripts.typecheck) detected.typecheck = "npm run typecheck";
  if (scripts.build) detected.build = "npm run build";
  return detected;
}

function nodeProfile(cwd: string): ProjectProfile | undefined {
  const manifest = decodeNodeManifest(readJsonFile(path.join(cwd, "package.json")));
  if (!manifest) return undefined;
  return {
    kind: "node",
    detected: nodeCommands(manifest.scripts),
    scripts: manifest.scripts,
    hasDocs: exists(path.join(cwd, "docs")) || exists(path.join(cwd, "README.md")),
  };
}

function pythonProfile(cwd: string): ProjectProfile | undefined {
  const hasPyproject = exists(path.join(cwd, "pyproject.toml"));
  const hasSetup = exists(path.join(cwd, "setup.py"));
  if (!hasPyproject && !hasSetup) return undefined;
  const hasTests = exists(path.join(cwd, "tests")) || exists(path.join(cwd, "test"));
  const detected: DetectedCommands = { lint: "ruff check .", typecheck: "mypy ." };
  if (hasTests) detected.tests = "pytest";
  return {
    kind: "python",
    detected,
    scripts: {},
    hasDocs: exists(path.join(cwd, "docs")),
  };
}

function rustProfile(cwd: string): ProjectProfile | undefined {
  if (!exists(path.join(cwd, "Cargo.toml"))) return undefined;
  return {
    kind: "rust",
    detected: { tests: "cargo test", lint: "cargo clippy", build: "cargo build" } satisfies DetectedCommands,
    scripts: {},
    hasDocs: exists(path.join(cwd, "docs")),
  };
}

function goProfile(cwd: string): ProjectProfile | undefined {
  if (!exists(path.join(cwd, "go.mod"))) return undefined;
  return {
    kind: "go",
    detected: { tests: "go test ./...", lint: "go vet ./...", build: "go build ./..." } satisfies DetectedCommands,
    scripts: {},
    hasDocs: exists(path.join(cwd, "docs")),
  };
}

function dotnetProfile(cwd: string): ProjectProfile | undefined {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(cwd);
  } catch {
    return undefined;
  }
  if (!entries.some((name) => name.endsWith(".sln") || name.endsWith(".csproj"))) return undefined;
  return {
    kind: "dotnet",
    detected: { tests: "dotnet test", build: "dotnet build" } satisfies DetectedCommands,
    scripts: {},
    hasDocs: exists(path.join(cwd, "docs")),
  };
}

function javaProfile(cwd: string): ProjectProfile | undefined {
  if (exists(path.join(cwd, "pom.xml"))) {
    return {
      kind: "java",
      detected: { tests: "mvn test", build: "mvn verify" } satisfies DetectedCommands,
      scripts: {},
      hasDocs: false,
    };
  }
  if (exists(path.join(cwd, "build.gradle")) || exists(path.join(cwd, "build.gradle.kts"))) {
    return {
      kind: "java",
      detected: { tests: "gradle test", build: "gradle build" } satisfies DetectedCommands,
      scripts: {},
      hasDocs: false,
    };
  }
  return undefined;
}

export function detectProject(cwd: string): ProjectProfile {
  const profile =
    nodeProfile(cwd) ?? pythonProfile(cwd) ?? rustProfile(cwd) ?? goProfile(cwd) ?? dotnetProfile(cwd) ?? javaProfile(cwd);
  return profile ?? { kind: "unknown", detected: {}, scripts: {}, hasDocs: false };
}

const COMMAND_KIND_RULES: readonly { kind: "test" | "lint" | "typecheck" | "build"; pattern: RegExp }[] = [
  { kind: "test", pattern: /(^|\s)(test|pytest|vitest|jest|mocha|cargo test|go test|dotnet test|mvn test|gradle test)\b/ },
  { kind: "lint", pattern: /(^|\s)(lint|eslint|biome check|ruff check|clippy|golangci-lint|shellcheck)\b/ },
  { kind: "typecheck", pattern: /(typecheck|\btsc\b|mypy|pyright|go vet)\b/ },
  { kind: "build", pattern: /(^|\s)(build|vite build|webpack|tsup|cargo build|go build|dotnet build|mvn verify|gradle build)\b/ },
];

/**
 * Classify a command line as one of the gate kinds. Used to turn an observed
 * bash call into evidence without trusting the model's own claim.
 */
export function classifyCommand(command: string): "test" | "lint" | "typecheck" | "build" | undefined {
  const normalized = command.trim().toLowerCase();
  return COMMAND_KIND_RULES.find((rule) => rule.pattern.test(normalized))?.kind;
}
