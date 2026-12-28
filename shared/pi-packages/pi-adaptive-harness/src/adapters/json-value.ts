/**
 * JSON boundary decoders.
 *
 * All `typeof`/shape checks on untrusted JSON happen here, once. Everything
 * downstream branches on decoded domain values instead of re-checking runtime
 * types. `JsonValue` comes from `config-files.ts` (the parser boundary).
 */

import type { JsonValue } from "./config-files.ts";

export type JsonObject = { [key: string]: JsonValue };

export function asObject(value: JsonValue | undefined): JsonObject | undefined {
  if (value === undefined || value === null || Array.isArray(value)) return undefined;
  return typeof value === "object" ? value : undefined;
}

export function asString(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asStringArray(value: JsonValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    out.push(item);
  }
  return out;
}

/** Decode an object of string values (e.g. package.json `scripts`). */
export function asStringMap(value: JsonValue | undefined): Record<string, string> {
  const object = asObject(value);
  if (!object) return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(object)) {
    if (typeof raw === "string") out[key] = raw;
  }
  return out;
}

/** Decode an array of objects with a string `source` field. */
export function asSourceList(value: JsonValue | undefined): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      out.push(entry);
      continue;
    }
    const object = asObject(entry);
    const source = asString(object?.source);
    if (source) out.push(source);
  }
  return out;
}
