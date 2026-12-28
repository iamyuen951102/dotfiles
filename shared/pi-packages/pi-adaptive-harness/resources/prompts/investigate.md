---
description: Investigate a failure to its root cause before changing code
argument-hint: "<symptom or failing command>"
---
Investigate this failure without changing code until the cause is proven.

Symptom: ${@:-<describe the symptom>}

1. Reproduce with the smallest command. Record the command and exit code.
2. Localize: which layer fails, and what evidence distinguishes it from the alternatives?
3. State the cause in one sentence: "X happens because Y, caused by Z."
4. Only then propose the minimal fix, plus the regression test that would have caught it.
5. Report: reproduction, evidence, cause, proposed fix, confidence, and what you could not verify.
