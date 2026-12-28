---
name: architecture
description: Design or change module boundaries, interfaces, data flow and migration plans. Use when a request spans multiple modules, changes a public interface, introduces a new subsystem, or needs a design decision recorded before implementation.
---

# Architecture

## Decide only what the task needs

An architecture document for a three-line change is waste. Scale the artifact to the decision:

- single module → a paragraph and the chosen interface;
- cross-module → interfaces, data flow, failure modes, migration order;
- new subsystem → the above plus operational concerns and rollback.

## Forces to make explicit

1. **Constraints** — runtimes, platforms, existing contracts, deployment model, team conventions.
2. **Quality attributes** — latency, throughput, durability, security, operability. Name the ones that matter and the ones you are trading away.
3. **Boundaries** — what owns state, what may call what, what must not be imported.
4. **Failure modes** — partial failure, retries, idempotency, recovery. Exactly-once is a claim you must prove or drop.

## Interfaces before implementations

Write the type/contract first, then the caller, then the implementation. If the interface is awkward to call, the design is wrong — fix it before writing bodies.

## Migration

- Land changes in reversible steps; each step must leave the system working.
- Additive first (new field, new endpoint), migrate readers, then remove the old path.
- Never combine a schema change and a behaviour change in one irreversible step.
- Record the rollback for each step.

## Reuse before invention

Search the codebase and installed plugins for an existing capability. Duplicating a subsystem is a maintenance contract you cannot afford. If you must diverge, record why.

## Output

A design note with: context, decision, alternatives considered, consequences, migration steps, and open questions. Keep it under two pages; link to code instead of pasting it.
