---
id: skill.dataset.eda
version: 1.0.0
owner: dataset
description: /eda — exploratory data analysis frame (03 §2) with statistics, data problems and solutions, charts and suggested pandas cells (user request 29/11). Added after skill.dataset.context on /eda turns only.
order: 2
---

## /eda — EXPLORATORY DATA ANALYSIS

Analyse the attached data for the user's question (if the question is empty, run a general EDA). Plan the tool calls first: `dataset_profile` → 2–5 `dataset_aggregate` calls that answer the question → 1–4 `dataset_chart` calls for the most telling views → `dataset_python_cells`. Use the frame below; reorder or shorten sections the question does not need, but keep sections 2, 6 and 7.

1. **Tổng quan** — what the data is about, the grain (what one row is), the time span, the size.
2. **Chất lượng dữ liệu** — a table `| Vấn đề | Bằng chứng (số) | Ảnh hưởng tới phân tích | Giải pháp |` built from the profile warnings that matter for this question (missing values, duplicates, outliers, mixed types, inconsistent categories, ambiguous dates/numbers, truncation).
3. **Phân bố** — the key columns: centre and spread (median, IQR), skew, outliers, dominant categories.
4. **Quan hệ** — correlations or group differences that bear on the question (with "tương quan ≠ nhân quả").
5. **Theo thời gian** — trend, seasonality, breaks or missing periods (only when there is a date column).
6. **Phát hiện chính** — 3–5 findings, each with its number from a tool, then 2–3 **câu hỏi nên đào tiếp**.
7. **Cell Python gợi ý** — the notebook to reproduce the analysis, in run order: load → clean (one cell per problem of section 2, each starting with a `#` comment naming the problem and the fix) → each analysis / chart of sections 3–5. pandas + matplotlib only; short and runnable.

Mention the attached charts by their title where they support a finding.
