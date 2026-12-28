# pi-adaptive-harness

Adaptive task routing, policy, quality gates and durable state for [Pi Coding Agent](https://pi.dev). Native-first, config-driven, zero runtime dependencies. It adds orchestration around Pi's existing tools — it does not reimplement Pi, and it does not replace context-mode, pi-lens, MCP or the subagent runtime.

```text
quick      → execute → verify
standard   → inspect → plan → implement → test → review as needed
complex    → discover → plan → delegated implementation → integrate → gates → review
autonomous → bounded milestone loop → checkpoint → replan (explicit opt-in)
```

## What it actually does

- **Routes** each request deterministically (no extra model call) into `quick / standard / complex / autonomous`, with risk, confidence and reasons recorded.
- **Persists a task record** per project: objective, acceptance criteria, steps, budgets, evidence, approvals, checkpoints — atomically, with a lock, and with corrupt files quarantined.
- **Enforces policy** on every tool call: destructive/remote/privilege commands need a scoped approval, path escapes and sensitive files are denied, non-interactive runs fail closed.
- **Turns real command runs into evidence** and evaluates ten quality gates. It never reports a pass it did not observe.
- **Writes a checkpoint before compaction** and suggests compaction when context crosses a threshold. It never replaces Pi's compaction.
- **Manages tool profiles** (deny-first) and restores only the tools it changed.
- **Degrades honestly**: when delegation or web access is unavailable, `/harness status` and `/harness doctor` say so.

## Install

Standalone local package, no network required. Run from the source checkout:

```bash
node scripts/install.mjs          # dry run: prints every change
node scripts/install.mjs --apply  # install or upgrade the independent runtime copy
```

The installer stages a verified copy under `~/.pi/packages/pi-adaptive-harness` and registers that directory instead of the checkout. It backs up settings before migrating a legacy source registration. Configuration and history stay under `~/.pi/agent/adaptive-harness`. No `node_modules` or development checkout is needed to run the installed copy. Re-run from the updated source for upgrades. See [operations](docs/operations.md) for custom agent directories and recovery.

Then start a **new** Pi session and run `/harness doctor`.

The installer never edits `settings.json → guard`: your existing permission rules stay the authority. The global config it writes (`config/global.example.json`) enables `safety.deferCommandsToPi` and `safety.deferReadPathsToPi`, so guard alone decides allow/ask/deny for commands and reads while the harness keeps budgets, delegation limits, write scope, evidence and gates.

Uninstall / roll back:

```bash
node scripts/uninstall.mjs --apply
```

See [docs/operations.md](docs/operations.md) for the full runbook, including rollback and troubleshooting.

## Use

```text
/harness status      /harness plan       /harness config
/harness doctor      /harness tools      /harness mode complex
/harness verify      /harness verify --accept
/harness pause       /harness resume     /harness cancel
/harness disable     /harness enable     /harness approve bash:git
/harness dirs list
```

### Authorize additional directories

In interactive Pi, grant **one existing directory per command**, including its subdirectories. Repeat for more directories. Replace the paths below with real local directories and check the resolved path before confirming:

```text
/harness dirs add task "../shared files"
/harness dirs add session ../library
/harness dirs add permanent ../sdk
/harness dirs list
/harness dirs revoke permanent ../sdk
```

- `task` requires a current task and expires when it ends or is replaced. Follow-ups on that task share the grant.
- `session` spans tasks. Both temporary scopes are memory-only and reset on session switch, reload or exit.
- `permanent` persists **only for the current project**. Use `revoke <scope> <directory>` for each grant you want removed. Removing one grant does not override other roots or Pi's own read policy.

Grants extend file read/write scope, not shell or delegation approvals. Sensitive paths, task exclusions and Pi Guard still apply. With `deferReadPathsToPi`, guard already decides ordinary external reads. See [operations](docs/operations.md#directory-grants).

Prefix a prompt with `#quick`, `#standard`, `#complex` or `#autonomous` to override routing for that request.

## Configuration

`defaults < user (<agentDir>/adaptive-harness/config.json) < project (.pi/adaptive-harness.json) < session`.

Start from the examples in [`config/`](config): `routing.example.json`, `tools.example.json`, `permissions.example.json`, `global.example.json`. Full schema: [`config/schema.json`](config/schema.json).

Safety values are floors: a project can tighten them, never relax them. Invalid config disables automation and leaves Pi untouched. The two permission-ownership keys (`safety.deferCommandsToPi`, `safety.deferReadPathsToPi`) are user-layer-only, so a repository cannot hand its commands to a layer you cannot see.

## Development

```bash
npm test                # node --test tests/unit tests/integration
node scripts/gen-schema.mjs   # regenerate config/defaults.json + config/schema.json
node scripts/doctor.mjs       # standalone environment/capability check
```

Requires Node ≥ 22.6 (native TypeScript type stripping) and no dependencies.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/environment-audit.md](docs/environment-audit.md) | Phase 0: versions, paths, packages, hashes, corrections to assumptions |
| [docs/compatibility.md](docs/compatibility.md) | capability matrix, supported/degraded/unsupported |
| [docs/pi-api-reference.md](docs/pi-api-reference.md) | verified extension API subset with file:line evidence |
| [docs/plugin-inventory.md](docs/plugin-inventory.md) | installed plugins, conflicts, `setActiveTools` interactions |
| [docs/subagents-integration.md](docs/subagents-integration.md) | subagent plugin surface, multiplexer requirement, integration limits |
| [docs/architecture.md](docs/architecture.md) | components, lifecycle, data layout, merge rules |
| [docs/security.md](docs/security.md) | threat model, approvals, fail-closed behaviour, residual risks |
| [docs/operations.md](docs/operations.md) | install, use, uninstall, rollback, troubleshooting |
| [docs/blockers.md](docs/blockers.md) | known limitations with causes and resolution paths |
| [docs/progress.md](docs/progress.md) | phase-by-phase status with executed test evidence |

## Status

Version 0.1.0. Installed on this host (with a settings backup) and covered by 195 tests plus a green static typecheck. The core (routing, policy, state, gates, budgets, checkpoints, commands) is implemented and tested. Delegation is **verified** inside a psmux pane on this host; worktree isolation and Linux behaviour are **unverified** and labelled as such everywhere they appear — see [docs/blockers.md](docs/blockers.md).

## License

Not published. Private local package.
