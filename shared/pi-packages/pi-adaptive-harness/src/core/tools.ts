/**
 * Tool profile management.
 *
 * Pi's runtime registry (`getAllTools`) is the source of truth. Profiles are
 * computed as pure functions so the same logic can be tested without Pi.
 *
 * Safety rules:
 *  - deny (`exclude`) wins over allow (`include`);
 *  - tools this harness did not enable are never disabled;
 *  - tools registered *after* a profile was applied are left alone
 *    (`inherit-main-only`), so a dynamically-registering plugin (MCP, lens)
 *    is not accidentally switched off.
 */

import type { ToolProfile } from "./config.ts";

export interface ToolInfoLite {
  name: string;
  /** "builtin" | "sdk" | extension source path. */
  source: string;
  exposure?: string;
  namespace?: string;
}

export interface ToolPlan {
  /** Final active set to hand to `setActiveTools`. */
  active: string[];
  enabled: string[];
  disabled: string[];
  /** Tools the profile mentions but the registry does not have. */
  missing: string[];
  /** Tools left untouched because the policy says to inherit their state. */
  inherited: string[];
}

/**
 * Glob-ish matcher: `*` wildcard, `mcp__server__*`, exact names.
 * Implemented without RegExp so a tool selector can never become a pattern
 * injection vector (and so matching stays cheap on every registry change).
 */
export function matchesToolSelector(name: string, selector: string): boolean {
  const pattern = selector.trim();
  if (pattern === "" || pattern === "*") return true;
  const parts = pattern.split("*");
  if (parts.length === 1) return name === pattern;
  const first = parts[0] ?? "";
  if (!name.startsWith(first)) return false;
  let pos = first.length;
  for (let i = 1; i < parts.length - 1; i += 1) {
    const part = parts[i] ?? "";
    const found = name.indexOf(part, pos);
    if (found < 0) return false;
    pos = found + part.length;
  }
  const last = parts[parts.length - 1] ?? "";
  if (last === "") return true;
  return name.length - last.length >= pos && name.endsWith(last);
}

export function matchesAny(name: string, selectors: readonly string[]): boolean {
  return selectors.some((selector) => matchesToolSelector(name, selector));
}

/**
 * Compute the active tool set for a profile.
 *
 * @param all      every configured tool from `pi.getAllTools()`
 * @param current  currently active names from `pi.getActiveTools()`
 * @param profile  the profile to apply
 * @param unknownPolicy what to do with active tools the profile does not mention
 */
export function computeToolPlan(
  all: readonly ToolInfoLite[],
  current: readonly string[],
  profile: ToolProfile,
  unknownPolicy: "inherit-main-only" | "deny" = "inherit-main-only",
  /** Tool names present when the session started; anything newer is dynamic. */
  baseline: readonly string[] = all.map((tool) => tool.name),
): ToolPlan {
  const known = new Set(all.map((tool) => tool.name));
  const baselineSet = new Set(baseline);
  const includeAll = profile.include.length === 0 || profile.include.includes("*");

  const enabled: string[] = [];
  const inherited: string[] = [];

  for (const tool of all) {
    if (tool.exposure === "hidden") continue;
    const included = includeAll || matchesAny(tool.name, profile.include);
    const excluded = matchesAny(tool.name, profile.exclude);
    if (excluded) continue;
    if (included) {
      enabled.push(tool.name);
      continue;
    }
    // Not in the profile. Only inherit when the tool appeared *after* the
    // session started and the policy allows it: that is a plugin registering a
    // tool mid-session, which the harness must not switch off. Tools that were
    // already present are disabled, so restrictive profiles stay meaningful.
    const isDynamic = !baselineSet.has(tool.name);
    if (isDynamic && current.includes(tool.name) && unknownPolicy === "inherit-main-only") {
      enabled.push(tool.name);
      inherited.push(tool.name);
    }
  }

  const active = [...new Set(enabled)].sort((a, b) => a.localeCompare(b));
  const disabled = all
    .map((tool) => tool.name)
    .filter((name) => !active.includes(name) && name !== "" && toolNotHidden(all, name));

  const missing = profile.include
    .filter((selector) => !selector.includes("*") && !known.has(selector))
    .sort((a, b) => a.localeCompare(b));

  return { active, enabled: [...new Set(enabled)].sort((a, b) => a.localeCompare(b)), disabled, missing, inherited };
}

function toolNotHidden(all: readonly ToolInfoLite[], name: string): boolean {
  return all.find((tool) => tool.name === name)?.exposure !== "hidden";
}

/**
 * Restore only the tools this harness previously managed.
 *
 * `managedBefore` are the names the harness enabled/disabled last time;
 * `currentActive` is the live state; `originalActive` is the state captured
 * before the harness first changed anything. A tool that appeared later is
 * left as-is (it was never ours), and a managed tool the user re-enabled
 * manually is not silently disabled again.
 */
export function computeRestorePlan(
  managedBefore: readonly string[],
  currentActive: readonly string[],
  originalActive: readonly string[],
): { active: string[]; restored: string[]; leftAlone: string[] } {
  const managed = new Set(managedBefore);
  const next = new Set(currentActive);
  const restored: string[] = [];
  const leftAlone: string[] = [];

  for (const name of managed) {
    const shouldBeActive = originalActive.includes(name);
    const isActive = next.has(name);
    if (shouldBeActive && !isActive) {
      next.add(name);
      restored.push(name);
    } else if (!shouldBeActive && isActive) {
      next.delete(name);
      restored.push(name);
    } else {
      leftAlone.push(name);
    }
  }

  return { active: [...next].sort((a, b) => a.localeCompare(b)), restored, leftAlone };
}

/** Diff two active sets for status output. */
export function diffActive(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    added: after.filter((name) => !beforeSet.has(name)).sort((a, b) => a.localeCompare(b)),
    removed: before.filter((name) => !afterSet.has(name)).sort((a, b) => a.localeCompare(b)),
  };
}

/** Group tool names by their plugin/source for `/harness tools`. */
export function groupBySource(all: readonly ToolInfoLite[]): { source: string; tools: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const tool of all) {
    const key = tool.source || "unknown";
    const list = groups.get(key) ?? [];
    list.push(tool.name);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .map(([source, tools]) => ({ source, tools: tools.sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.source.localeCompare(b.source));
}

/** Default profile names that the harness itself understands. */
export const BUILTIN_PROFILE_NAMES = ["default", "scout", "planner", "reviewer", "developer", "tester"] as const;
