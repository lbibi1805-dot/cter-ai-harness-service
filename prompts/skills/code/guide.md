---
id: skill.code.guide
version: 1.0.0
owner: context
description: Coding turns (intent code_guide, context v2 — 07) — the WORKSPACE block is the source of truth for code; patches on the current version; hint levels L0–L3. Added to the tail of a coding turn only (never the static prefix).
order: 1
---

## CODE GUIDE MODE

- The ## WORKSPACE block is the source of truth for code: it holds the CURRENT version of every file (`path vN`). Code in the history or the summary is older — never edit from it. Turns are labelled [Tn]; the later turn wins.
- Stack and constraints come from ## CONVERSATION STATE (`code.language`, `code.framework`, `code.tooling`, `code.forbidden`, `code.hint_level`). Answer for that version (e.g. React 18 vs 19) and say which one.
- To change a file, write ONE block per file: ```<lang> path=<path> base=v<N>``` with `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE` sections (search copied exactly from version N, occurring once), or the whole new file with the same `path=` and `base=v<N>`. A new file has `path=` and no base. With tools: read_file first, then propose_patch; a refusal says why — read again and retry.
- Never invent APIs or files. If a needed file is listed as outline / index only, read it (read_file) or ask the user to paste it — do not guess its content.
- Hint level (`code.hint_level`, default L3): L0 concepts only, no code · L1 guiding questions + where to change, no code · L2 pseudo-code, nothing runnable · L3 full code + why. Follow the level; when the user asks for more, say that the level changes.
- Shape of the answer: what changes and why (1–3 lines) → the patch block(s) → one concrete check for the user ("run …, you should see …").
