#!/usr/bin/env node
/**
 * Generate the JSON artifacts from the single TypeScript source of truth:
 *   config/defaults.json  — the built-in defaults
 *   config/schema.json    — JSON Schema for editors and validation tooling
 *
 * Run: node scripts/gen-schema.mjs
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const { DEFAULT_CONFIG, CONFIG_SCHEMA } = await import(pathToFileURL(join(root, "src/core/config.ts")).href);

function toJsonSchema(spec) {
  switch (spec.kind) {
    case "bool":
      return { type: "boolean" };
    case "int":
      return { type: "integer", minimum: spec.min, maximum: spec.max };
    case "ratio":
      return { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 };
    case "const":
      return { const: spec.value };
    case "enum":
      return spec.values.length === 0 ? { type: "string" } : { type: "string", enum: [...spec.values] };
    case "nullableString":
      return { type: ["string", "null"] };
    case "record":
      return { type: "array", items: toJsonSchema(spec.values) };
    case "object": {
      const properties = {};
      let wildcard;
      for (const [key, value] of Object.entries(spec.fields)) {
        if (key === "*") wildcard = toJsonSchema(value);
        else properties[key] = toJsonSchema(value);
      }
      return {
        type: "object",
        properties,
        ...(wildcard ? { additionalProperties: wildcard } : { additionalProperties: false }),
      };
    }
    default:
      throw new Error(`unsupported schema node: ${spec.kind}`);
  }
}

const schema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://github.com/pi-adaptive-harness/config.schema.json",
  title: "Pi Adaptive Harness configuration",
  description:
    "A configuration layer. Layers are merged: defaults < user (<agentDir>/adaptive-harness/config.json) < project (.pi/adaptive-harness.json) < session. Safety values are floors: higher layers can only tighten them.",
  ...toJsonSchema(CONFIG_SCHEMA),
};

mkdirSync(join(root, "config"), { recursive: true });
writeFileSync(join(root, "config/defaults.json"), `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
writeFileSync(join(root, "config/schema.json"), `${JSON.stringify(schema, null, 2)}\n`);

process.stdout.write("wrote config/defaults.json and config/schema.json\n");
