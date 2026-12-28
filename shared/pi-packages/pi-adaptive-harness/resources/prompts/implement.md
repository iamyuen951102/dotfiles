---
description: Plan and implement a feature with explicit acceptance criteria and evidence
argument-hint: "<feature description>"
---
Implement the following, using the harness workflow.

Feature: ${@:-<describe the feature>}

1. State the acceptance criteria as measurable checks (no vague "works correctly").
2. Inspect the relevant code and name the files you will change.
3. Implement the smallest change that satisfies the criteria.
4. Run the project's test/lint/typecheck commands and paste the command plus exit code.
5. Report: changed files, evidence, anything not verified, and residual risk.

Do not claim completion without evidence. If a verification command cannot run, say why.
