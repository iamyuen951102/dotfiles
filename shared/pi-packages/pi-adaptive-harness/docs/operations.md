# Operations: install, use, uninstall, roll back

## Prerequisites

- Pi 1.7.0 (verified). Older/newer versions load the extension but the API subset has not been verified.
- Node.js ≥ 22.6 for the scripts and tests (the host runs 26.14).
- No network access is required to install a **local** package.

## Install or upgrade (standalone local package)

Run these commands from a trusted source checkout. The default runtime is
`~/.pi/packages/pi-adaptive-harness`. A custom `PI_CODING_AGENT_DIR` other than
the default uses `<agentDir>/packages/pi-adaptive-harness` for isolation.
`PI_HARNESS_HOME` selects the state directory independently.

```bash
# 1. dry run — prints everything it would do, changes nothing
node scripts/install.mjs

# 2. apply (requires your explicit go-ahead)
node scripts/install.mjs --apply

# 3. new Pi session, then:
/harness doctor
/harness status
```

What `--apply` does, in order:

1. backs up `<agentDir>/settings.json` to `<dataDir>/backups/` and records its sha256;
2. stages the runtime files on the destination volume, verifies their SHA-256 hashes and registers the standalone path with `pi install`. When migrating from a plain local source entry, it removes that registration with `pi remove` **only after** verifying the new one. The source checkout stays intact. Duplicate or filtered legacy entries must be resolved manually;
3. copies the role templates that are **missing** from `<agentDir>/agents/` (`architect.md`, `documenter.md`); existing roles are never overwritten;
4. writes `<agentDir>/adaptive-harness/config.json` from `config/global.example.json` **only when you have no harness config yet** — an existing user config is kept as-is; it also writes `install-manifest.json` with the hashes of everything it created.

It does not touch `auth.json`, models, other packages, sessions, `settings.json → guard`, or your project directory. Permission rules remain exclusively in `settings.json → guard`.

The copy includes the manifest, extension, source modules, resources, config, maintenance scripts, README and this runbook. Pi supplies host dependencies. Development dependencies, tests, audit data and Git metadata are not installed. Running from the installed directory does not fetch or update the source.

**Upgrades:** run the installer from a newer checkout. A verified unchanged tree is reused. A changed release is staged and the previous verified tree is retained as a sibling ending in `.previous`. The installer refuses to overwrite an unmanaged, linked or locally edited runtime. If registration fails, check `pi list`, keep the settings backup and retry from the original checkout. Never register both directories permanently. The installer uses the Pi CLI for registration and never rewrites your settings directly.

## Daily use

| Command | Purpose |
| --- | --- |
| `/harness status` | mode, task, steps, budget, context, gates, plugin capabilities |
| `/harness doctor` | environment checks, config validity, conflicts, degraded capabilities |
| `/harness plan` | objective, acceptance criteria, steps, last gate results |
| `/harness mode auto\|quick\|standard\|complex\|autonomous` | session-only mode override |
| `/harness tools` | tool groups, active/total, available profiles |
| `/harness tools <profile>` | apply a profile (deny-first; restores on disable) |
| `/harness verify` | evaluate gates and show the table |
| `/harness verify --accept` | complete only if every required gate passes |
| `/harness pause` / `/harness resume [id]` | checkpoint + pause / re-check + resume |
| `/harness cancel` | terminal cancellation |
| `/harness approve <action>` | record a 30-minute scoped approval |
| `/harness config` | effective config and which layer set each value |
| `/harness disable` / `/harness enable` | turn the harness off/on (restores tools) |

Routing hints: prefix a prompt with `#quick`, `#standard`, `#complex`, or `#autonomous` to override classification for that request. `autonomous` is never selected automatically unless the user config sets `routing.autoAutonomous: true`.

## Where state lives

```text
<agentDir>/adaptive-harness/
  config.json                  # user config (edit this or use .pi/adaptive-harness.json)
  state/<projectKey>/          # one JSON per task + .lock
  checkpoints/                 # markdown checkpoints written before compaction
  traces/                      # redacted NDJSON, 14-day default retention
  backups/                     # settings.json backups
```

To reset a project's tasks, delete `state/<projectKey>/`. To reset traces, delete `traces/`.

## Configuration

Precedence: defaults < user (`<agentDir>/adaptive-harness/config.json`) < project (`.pi/adaptive-harness.json`, trusted projects only) < session.

Copy a fragment from `config/*.example.json` into your config file. Unknown keys are rejected — that is intentional, so a typo cannot silently disable a safety setting. Note the consequence: an invalid **user** config is skipped entirely and the harness turns itself off (`enabled=false`) rather than half-applying, so neither layer decides until you fix it. `/harness doctor` reports the parse error and `/harness config` shows which sources were found.

Safety values are floors: a project file can make the harness stricter, never looser. `telemetry.localOnly` cannot be turned off.

### Directory grants

Use `/harness dirs list` to see extra roots grouped by lifetime. Use `/harness dirs add <task|session|permanent> <directory>` or replace `add` with `revoke`. Each change requires confirmation in TUI or interactive RPC. Quotes are optional; the rest of the line is one path, relative to the project or absolute. Select a real local directory, not a volume root, network path, symlink, credential store or Pi data directory. For a deleted directory, revoke using the path printed by `list`.

Permanent grants live in `<dataDir>/directory-grants/<projectKey>.json`, not repository config. The default data directory is `<agentDir>/adaptive-harness`; `PI_HARNESS_HOME` overrides it. Changes apply on the next scope check, including other sessions for this project. If the store is unavailable or malformed, permanent grants fail closed; inspect and back up the affected project file outside Pi before repairing it. To reset it, move just that file aside while sessions are closed. No migration or installer changes are required.

Revocation does not cancel operations already dispatched. If a changed file is now out of scope, the scope gate reports it and the secret scanner will not open it. Review external changes before revoking. The project Git check does not crawl other repositories.

### Who owns a permission decision

Two keys decide whether the harness enforces its own command/read policy or leaves it to Pi's permission layer (`settings.json → guard`). Both default to `false` (the harness enforces, fail-closed) and **only the user layer may set them** — a repository cannot hand its commands to a layer you cannot see.

| Key | `false` (default) | `true` |
| --- | --- | --- |
| `safety.deferCommandsToPi` | harness classifies `bash`/`powershell` and asks/denies on `medium`/`high` risk, on top of guard | guard alone decides allow/ask/deny; the harness still classifies and records the risk as trace evidence, but never asks or blocks |
| `safety.deferReadPathsToPi` | reads must stay inside the task scope (by default project cwd) or a granted directory; credentials/keys are denied | read root scope is left to guard (reads outside the project are allowed); credentials/keys and task-scope exclusions are still denied by the harness |

Write scope, budgets, delegation limits, evidence and gates are **not** affected by either key: the harness keeps enforcing those. `config/global.example.json` enables both keys, but `scripts/install.mjs` writes them as `false` when it cannot find an enabled `guard` block in `settings.json` — handing decisions to a layer that does not exist would leave commands unguarded. `/harness doctor` adds a `permission owner` check that fails in exactly that situation.

`/harness doctor` prints the resolved choice (`commands: …`, `read paths: …`) so the mode is never invisible.

## Uninstall

```bash
node scripts/uninstall.mjs            # dry run
node scripts/uninstall.mjs --apply    # remove package entry + files it created
node scripts/uninstall.mjs --apply --purge-data   # also delete task state/traces
```

Run the uninstaller from the original checkout or by absolute path to the installed `scripts/uninstall.mjs` from outside the runtime directory. The uninstaller:

- removes only the `pi-adaptive-harness` entry via `pi remove`;
- removes the standalone runtime only if its complete file inventory and hashes still match. A modified runtime is kept as a whole. Managed agent roles and the config created by the installer are checked individually; edits are kept. Source checkouts and previous runtime backups are never removed;
- with `--purge-data`, deletes `state/`, `checkpoints/` and `traces/` only; `backups/` and a kept user config survive, because the rollback instructions point at them;
- leaves other packages, models, auth, sessions and your project untouched;
- keeps task data unless `--purge-data` is given.

## Rollback

| Situation | Action |
| --- | --- |
| Harness misbehaves in a session | `/harness disable` (restores tools, writes `enabled:false`), then start a new session |
| Bad config | restore `backups/config.json.bak-*` or delete `config.json` (defaults apply) |
| Broken package registration | `node scripts/uninstall.mjs --apply`, then restore `settings.json` from `backups/settings.json.bak-*` if needed |
| Corrupt task state | delete `state/<projectKey>/`; corrupt files are already quarantined automatically |
| Tool set looks wrong after a profile | `/harness disable` (restores the original active set) or start a new session |
| Need everything gone | `node scripts/uninstall.mjs --apply --purge-data` |

Rollback never requires editing Pi's source or reinstalling Pi.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `harness disabled` in the footer | config invalid or `enabled:false` | `/harness config`, then `/harness doctor` |
| `delegation unavailable` | no cmux/tmux/zellij/WezTerm | start Pi inside one of them; everything else still works |
| Gates stuck at `not_run` | the command was never run in this session | run the project's test command; evidence is captured from the tool result |
| `secret_scan` fails on a test fixture | the fixture contains a real-looking key | add `// harness:allow-secret` in that file (visible in review), or remove the literal |
| `cannot accept — gates are not passing` | a required gate failed or has no evidence | read `/harness verify` output, fix, re-run |
| Task always `paused` after restart | by design: a restored task must be resumed explicitly | `/harness resume` after checking `git status` |
| `another harness instance holds the task lock` | a second Pi session in the same project | close it; stale locks (>10 min or dead PID) are reclaimed automatically |
| Footer status missing | not a TUI session (`print`/`json` mode) | expected; use `/harness status` |
| No `/harness` command | package not registered, or session not restarted | `node scripts/doctor.mjs`, then restart Pi |

## Verified vs unverified operations

| Operation | Status |
| --- | --- |
| Unit + integration suite (`node --test`) | verified, 195/195 — see `docs/progress.md` |
| Static typecheck (`npx tsc -p tsconfig.json --noEmit`) | verified, exit 0 |
| Install/uninstall scripts (dry run) | verified on this host |
| Global config written by the installer (`config/global.example.json`) | **applied** on 2026-12-03; `settings.json` hash unchanged (`82aab9b8…`), so `guard` was not touched |
| `pi install` of this package | **applied** on 2026-12-02 (settings.json backed up first) |
| Loading the extension in a live Pi session | verified twice: isolated `--agent-dir` load, then the installed package |
| `/harness …` command dispatch | verified in TUI-style and `pi -p` runs; in Git Bash prefix with `MSYS_NO_PATHCONV=1` (B8) |
| Real delegation | unverified (no multiplexer) |
| Linux | unverified |
