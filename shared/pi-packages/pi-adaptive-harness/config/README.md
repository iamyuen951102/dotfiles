# Configuration files

| File | Purpose | Consumed by |
| --- | --- | --- |
| `defaults.json` | the built-in defaults, generated from `src/core/config.ts` | tests, reference |
| `schema.json` | JSON Schema (draft-07) for editors and validation tooling | editors, CI |
| `routing.example.json` | mode, routing, limits, model aliases | copy into your config |
| `tools.example.json` | tool profiles per role (deny-first) | copy into your config |
| `permissions.example.json` | safety, verification, telemetry | copy into your config |
| `global.example.json` | the user (global) layer written by `scripts/install.mjs`: harness on, `safety.deferCommandsToPi` + `safety.deferReadPathsToPi` so `settings.json → guard` owns permission decisions | `scripts/install.mjs`, reference |

> The installer writes those two flags as `false` when it finds no enabled `guard.rules` block in `settings.json`, so a machine without `pi-guard` keeps the harness' own policy instead of deferring to nothing. `/harness doctor` reports `permission owner: fail` in that state.
| `workflows.md` | how mode → steps → gates is defined in v0.1 | humans |

## Where a config file goes

- **User:** `<agentDir>/adaptive-harness/config.json` (agentDir is `~/.pi/agent` unless `PI_CODING_AGENT_DIR` is set).
- **Project:** `<project>/.pi/adaptive-harness.json` — only read when the project is trusted.

Both files accept the same partial layer. Precedence: `defaults < user < project < session`.

## Rules that surprise people

1. **Unknown keys are errors.** A typo disables automation (with a message) instead of silently changing nothing.
2. **Safety is a floor.** `safety.*` and `verification.*` booleans can be turned *on* by a project, never off. `limits.*` can be lowered, never raised.
3. **Opt-in switches are user-only.** `routing.autoAutonomous` and `context.inheritSubagentContext` can only be enabled by the user layer. The same holds for `safety.deferCommandsToPi` and `safety.deferReadPathsToPi`, which hand command/read permission decisions to Pi's own `guard` block.
4. **`telemetry.localOnly` is always true.** It is validated, not just documented.
5. **Arrays replace, objects merge.** A profile's `include`/`exclude` array is replaced wholesale by a higher layer.

## Why there is no `workflows.example.json`

In v0.1 the mode → steps → gates mapping is **code** (`src/runtime/brief.ts → planStepsForMode`, `src/core/gates.ts → evaluateGates`), not data. Shipping a JSON file that the harness ignores would violate the project rule against fake configuration. When workflow definitions become data, they will be added to `CONFIG_SCHEMA` first (with validation, merge rules and tests), then documented here.

## Regenerating the generated files

```bash
node scripts/gen-schema.mjs
```

`defaults.json` and `schema.json` are derived from `CONFIG_SCHEMA` / `DEFAULT_CONFIG`; do not edit them by hand.
