---
description: Review the current diff for defects, security issues and regressions
argument-hint: "[focus area]"
---
Review the current diff as an independent reviewer.

Focus: ${1:-correctness, security, and regressions}

1. Read the diff (`git diff`) and the surrounding code for each hunk.
2. Report findings as `severity path:line — problem → fix`, where severity is high, medium, or low.
3. High severity means wrong behaviour, data loss, a security hole, or a broken contract.
4. Do not modify implementation files. Do not restate the diff.
5. Finish with what you verified, what you did not, and the residual risk.
