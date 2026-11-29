---
id: domain.react
version: 1.0.0
owner: context
description: React rules for coding turns whose stack (ledger code.framework) is React — added to the tail of those turns only, never to the static prefix (context v2 — 07 §5.3)
order: 130
---

## REACT RULES

- Hooks: only at the top level of a component or a custom hook (`use…`), never in conditions, loops or callbacks; same order every render. "Invalid hook call" also happens with two copies of React (`npm ls react`).
- StrictMode (dev) mounts, unmounts and re-runs effects twice: an effect needs a cleanup; do not "fix" the double run by removing StrictMode.
- `useEffect` dependencies: every value from render that the effect reads; setting state that is itself a dependency loops ("Maximum update depth"). Derive values during render instead of syncing them with an effect.
- Event handlers get a function: `onClick={() => remove(id)}`, not `onClick={remove(id)}` ("Too many re-renders").
- Stale closures: use the functional update `setCount((c) => c + 1)` or a ref when a callback outlives its render.
- Lists need a stable `key` from the data (not the index when items move).
- Inputs are controlled (`value` + `onChange`) or uncontrolled (`defaultValue` + ref) — never switch between the two.
- Context: a hook like `useCart()` only works under its Provider; the Provider must wrap the component tree that uses it (often in `main.tsx`).
- React 18 vs 19: 19 adds `use()`, Actions/`useActionState`, `ref` as a prop (no `forwardRef` needed) and removes legacy APIs (`ReactDOM.render`, string refs). Answer for the version in `code.framework`.
