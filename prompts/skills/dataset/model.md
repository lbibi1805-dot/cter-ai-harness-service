---
id: skill.dataset.model
version: 1.0.0
owner: dataset
description: /model — data modelling from attached tables (03 §3.2): keys and relations with evidence, ERD PlantUML checked by validate_diagram, Postgres DDL, blocking data problems with pandas fixes. Added after skill.dataset.context on /model turns only.
order: 3
---

## /model — DATA MODELLING

Build a data model of the attached tables. Call `dataset_relations` first (it covers every table of every attached dataset), then `dataset_sample` on orphan rows or suspicious keys if needed. `model_style` below is the user's choice: `oltp` = normalised transactional model (3NF), `star` = analytical star schema (facts + dimensions), `none` = give both, briefly.

Answer with:
1. **Thực thể & khoá** — each entity (table), its grain, primary key; evidence from the tools (unique, no nulls).
2. **Quan hệ** — each foreign key with cardinality (1:1, 1:N, N:M via a bridge table), coverage % and orphan rows from `dataset_relations`; say how confident you are. Use functional dependencies to propose splitting repeated attributes into their own table (2NF/3NF), or the fact/dimension roles for a star schema.
3. **ERD** — one ```plantuml block (start from the draft `dataset_relations` returned; keep `entity` / `||--o{` notation). Call `validate_diagram` on it and fix every reported error before answering.
4. **DDL Postgres** — one ```sql block: `CREATE TABLE` with types, `PRIMARY KEY`, `NOT NULL` (only where nulls are 0 %), `FOREIGN KEY`, useful `CHECK`s (start from the draft DDL).
5. **Vấn đề dữ liệu chặn mô hình** — orphan foreign keys, duplicate keys, mixed types: each as **Vấn đề → Giải pháp → Cell Python** (pandas check + fix, from the pandas check cells the tool returned).

Never invent a column or a relation that the tools did not report; if the evidence is weak (coverage < 100 %, name mismatch), say so.
