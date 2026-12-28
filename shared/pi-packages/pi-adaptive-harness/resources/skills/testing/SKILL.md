---
name: testing
description: Choose, write and run the right tests for a change, and report honest evidence. Use when adding a feature, fixing a bug, or when a task needs a verification gate before it can be called done.
---

# Testing

## Find the project's real commands first

Read the manifests (`package.json` scripts, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Makefile`). Use declared scripts before inventing commands. Do not run install/build steps that could reach the network without approval.

## Choose the level

| Change | Minimum evidence |
| --- | --- |
| Pure function / parser | unit test on boundaries and one realistic input |
| Bug fix | a test that fails before the fix and passes after |
| API/handler | integration test through the real entry point |
| UI | a scripted check of the rendered DOM or a manual reproduction with screenshots |
| Refactor | existing suite unchanged and green; no behaviour change asserted |

## Writing tests that hold up

- One behaviour per test; the name states the expectation, not the implementation.
- Assert on observable outcomes, not internal call order, unless the call order *is* the contract.
- Deterministic: inject time, randomness, and I/O. No sleeps as synchronization.
- Cover the failure path: invalid input, empty state, permission denied.
- Fixtures belong next to the test; never read from a developer's home directory.

## Reporting

Pass evidence is a command, an exit code, and a short redacted excerpt:

```
npm test  →  exit 0  →  42 passed
```

If a suite cannot run (missing toolchain, no network, platform mismatch), report `not_run` with the reason. Never report a pass you did not observe, and never delete or weaken a test to make a gate green.
