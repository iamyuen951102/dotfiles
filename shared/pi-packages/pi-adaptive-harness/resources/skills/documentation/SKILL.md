---
name: documentation
description: Write or update README files, usage docs, architecture notes, changelogs and inline documentation for a change. Use when behaviour, configuration, installation or public interfaces change.
---

# Documentation

## Write for the reader's next action

Every document answers one question: what should the reader do next? Lead with the command, the decision, or the constraint — not with history.

## What must be updated when code changes

| Change | Document |
| --- | --- |
| New public function/CLI flag/config key | reference + example |
| Changed default or behaviour | migration note + changelog entry |
| New failure mode | troubleshooting entry with the symptom text |
| New dependency or install step | README prerequisites |
| Removed capability | deprecation note with the replacement |

## README shape

1. One-sentence purpose.
2. Install (exact commands, prerequisites, platforms actually tested).
3. Quick start that works copy-pasted.
4. Configuration table: key, type, default, effect.
5. Operations: logs, state locations, how to reset.
6. Troubleshooting: symptom → cause → fix.
7. Known limitations, stated plainly.

## Rules

- Examples must be executed or explicitly marked untested.
- Never document a feature that does not exist; a stub with a confident doc is worse than no doc.
- Keep commands copy-pasteable: no `<placeholder>` inside a fenced block without saying so.
- Prefer one canonical example over five variations.
- Changelog entries state the user-visible effect, not the file that changed.
