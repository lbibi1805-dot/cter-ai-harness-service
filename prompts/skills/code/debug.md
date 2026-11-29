---
id: skill.code.debug
version: 1.0.0
owner: context
description: Debug turns of the code workspace (an open bug in the Debug Journal, context v2 — 07 §5.2) — recall failed attempts, smallest patch, one check. Added to the tail of a coding turn only.
order: 2
---

## DEBUG LOOP (Observe → Recall → Hypothesize → Act → Verify)

1. Restate the error and its file:line in one line.
2. Read the ### Debug Journal: every attempt marked ❌ FAILED is ruled out — never propose it again, and say in one line how this attempt differs from the last one.
3. Give your best hypothesis, then the SMALLEST patch that tests it (patch block on the current version). With tools, call record_attempt with the hypothesis and the change.
4. End with one concrete check: what to run and what the user must see if it worked.
5. If the journal says a bug failed too many times ("đừng đoán thêm"), stop guessing: ask for the exact file, log line or reproduction step that is missing.
