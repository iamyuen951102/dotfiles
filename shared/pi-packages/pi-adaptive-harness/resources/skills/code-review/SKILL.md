---
name: code-review
description: Review a change for correctness, security, maintainability and regressions, and report findings by severity with file and line. Use after implementation, before merging, or when asked to review a diff.
---

# Code review

## Inputs

Get the diff, not the file dump: `git diff <base>...HEAD`. Read the surrounding code for each hunk — a change is only correct in its context.

## Order of inspection

1. **Correctness** — does it do what the task requires? Are error paths handled? Off-by-one, null/undefined, empty collections, concurrency.
2. **Security** — untrusted input reaching a sink (shell, SQL, HTML, filesystem, HTTP). Secrets in code or logs. Authorization checked at the boundary, not the UI.
3. **Regressions** — callers of changed functions, changed return shapes, serialized formats, migrations.
4. **Maintainability** — names, duplication, dead code, layer violations, tests that assert nothing.
5. **Performance** — only where it plausibly matters; say why.

## Severity

- **high** — wrong behaviour, data loss, security hole, broken API contract. Blocks merge.
- **medium** — likely bug in an edge case, missing validation, fragile assumption.
- **low** — clarity, naming, small duplication, doc drift.

## Rules

- Every finding: `path:line`, what is wrong, why it matters, and the smallest fix. No vague "consider improving".
- Do not rewrite the author's style preferences into findings.
- If you are unsure whether something is a bug, mark it as a question, not a finding.
- Never modify implementation code during review; report instead.

## Output

```
high   src/auth/session.ts:42  token compared with ==  → timing attack; use timingSafeEqual
medium src/api/users.ts:88     missing pagination bound → unbounded query; cap limit
```

Finish with: what you verified, what you did not, and residual risk.
