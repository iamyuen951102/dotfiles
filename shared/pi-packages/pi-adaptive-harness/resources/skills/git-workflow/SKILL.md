---
name: git-workflow
description: Safe git workflow for staging, committing, branching and reviewing changes. Use when preparing a commit, splitting work into commits, rebasing, resolving conflicts, or deciding what belongs in a pull request.
---

# Git workflow

## Before you touch git

1. Inspect state: `git status --porcelain` and `git diff --stat`. Never assume a clean tree.
2. Identify the base commit: `git rev-parse HEAD`. Record it when the task involves multiple commits.
3. If the tree is dirty and you did not make the changes, stop and ask. Do not stash, commit, or discard someone else's work.

## Committing

- One logical change per commit. If the diff spans unrelated areas, split it.
- Stage explicit paths (`git add path/to/file`), never `git add -A` in a repository with untracked artifacts.
- Message shape: imperative subject under 72 characters, blank line, then why (not what) the change is needed.
- Re-read `git diff --cached` before committing. A commit you did not read is a commit you cannot defend.

## Destructive operations

`git reset --hard`, `git clean -fd`, `git checkout -- .`, `git restore .`, force pushes, and history rewrites are **high risk**:

- they need explicit user approval for the exact command;
- prefer `git stash push -m "why"` over discarding;
- never force push a shared branch.

## Branches and integration

- Feature work on a branch; verify the base is current before merging.
- Rebase only local commits. Rebasing pushed commits rewrites shared history.
- On conflict: stop, show the conflicting files, and resolve by reading both sides. Never "resolve" by taking one side blindly.
- Worktrees are isolation for *files*, not for networks, credentials, or services.

## Reporting

End with: base commit, files changed, commands run, test results, and anything intentionally left uncommitted.
