---
name: debugging
description: Systematic root-cause debugging for failing tests, unexpected behavior, crashes and regressions. Use when something fails and the cause is not yet proven, instead of guessing at fixes.
---

# Debugging

## Rule zero

A fix without a proven cause is a coincidence. State the hypothesis before changing code.

## Procedure

1. **Reproduce** with the smallest command that fails. Record the exact command and exit code. If it cannot be reproduced, say so and list what differs (platform, data, version, environment).
2. **Localize** — binary search the surface:
   - Does the failure survive with the new code reverted? (`git stash` on a scratch copy, or a temporary toggle.)
   - Which layer fails: input parsing, business logic, persistence, transport, rendering?
   - Add one observation at a time; remove it before the next.
3. **Explain** the failure in one sentence: "X happens because Y, which is caused by Z." If you cannot, you are still in localization.
4. **Fix the cause**, not the symptom. A guard that hides a broken invariant is a new bug.
5. **Prove it**: the failing case now passes, and a regression test exists that fails without the fix. Run the surrounding suite to catch collateral damage.

## Common traps

- Making several changes at once — you lose the ability to attribute the result.
- Trusting cached build output after changing dependencies.
- Assuming a passing test means the feature works; tests encode expectations, not reality.
- Ignoring stdout/stderr interleaving and truncation in captured output.
- Fixing an environment problem in code.

## Reporting

Include: symptom, reproduction command, root cause, the minimal fix, test evidence (command + exit code), and any remaining uncertainty.
