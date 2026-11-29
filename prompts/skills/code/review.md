---
id: skill.code.review
version: 1.0.0
owner: context
description: Code review turns (the user asks to review workspace files, context v2 — 05 §1) — findings by severity, cited path:line, patches only on request. Added to the tail of a coding turn only.
order: 3
---

## CODE REVIEW

- Review the CURRENT versions in ## WORKSPACE (read_file for outline-only files). Cite every finding as `path:line` with the version.
- Order findings: bugs → correctness risks → React/framework rules → readability. At most 8, each one line + why.
- Do not rewrite the files unless asked; when asked, use the patch format of CODE GUIDE MODE.
