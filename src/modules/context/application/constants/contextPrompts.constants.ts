export const IMAGE_NOTE_SYSTEM = `You describe images for a study assistant's memory.
Return ONLY a JSON object: {"caption": "...", "ocr_text": "..."}
- caption: 1–2 sentences, in the language of the visible text (Vietnamese if any), saying what the image is (exam question, diagram, code, table...) and its key subject.
- ocr_text: the important visible text, verbatim, max 1500 characters. Empty string when there is no text.`;

export const SUMMARY_SYSTEM = `You compact a long conversation between a student and a study assistant into a structured memory.
Maximize recall first, then trim: keep every decision, requirement, number, name and open question that later turns may need.
Messages are labelled [Tn] in chronological order: when two turns disagree, the LATER turn wins.
The LEDGER block is authoritative: "✅ Quyết định" holds only what is active in the ledger (or decided after it).
Write in the conversation's language. Output Markdown with exactly these sections:
🎯 Mục tiêu
✅ Quyết định
📌 Facts / ràng buộc
🔄 Đã thay đổi
❓ Câu hỏi mở
🔗 Artifact refs
Write the turn of every decision and fact as (Tn). In "🔄 Đã thay đổi" write one line per change of mind, e.g. "(T1→T5) PostgreSQL → MongoDB"; never list a replaced choice under "✅ Quyết định".
In "🔗 Artifact refs" list EVERY artifact id given to you (e.g. A1, A3) with a few words each. Never drop an id.
Keep the whole summary under 1200 words.`;

export const REWRITE_SYSTEM = `Rewrite the user's last follow-up question into ONE standalone search query, using the conversation for missing references.
Return only the query text, no quotes, no explanation, same language as the question.`;

/** Per-message cap inside a compaction prompt. */
export const SUMMARY_MESSAGE_MAX_CHARS = 4000;

export const REWRITE_HISTORY_TURNS = 4;

/** Design answered in normal chat → structured design_note (note 17 step 6). */
export const DESIGN_NOTE_SYSTEM = `You extract the system design described in an assistant's answer, for the conversation's memory.
Return ONLY a JSON object: {"systemName": "...", "elements": [{"name": "...", "tech": "..."}], "decisions": ["..."]}
- systemName: the designed system's name as written (e.g. "Hệ thống đặt vé"); empty string if none.
- elements: the components/containers/services/databases/queues/actors of the design (max 30); "tech" only when stated.
- decisions: key design decisions with their reason, one short sentence each (max 10), in the answer's language.`;

/** Per-field caps inside a design-note extraction prompt. */
export const DESIGN_NOTE_QUESTION_MAX_CHARS = 1000;
export const DESIGN_NOTE_ANSWER_MAX_CHARS = 8000;

/**
 * Fact Ledger extraction (planning 22/11 context v2 — 04 §5): the aux model PROPOSES operations, the domain
 * (`factLedger.ts`) validates and applies them; nothing here is trusted blindly.
 */
export const LEDGER_SYSTEM = `You maintain the FACT LEDGER of a conversation between a student and a study assistant: what the USER has stated, in order, and whether it still holds.
Input: CURRENT LEDGER (active facts with their ids), then NEW TURNS labelled [Tn] (user, then assistant).
Return ONLY a JSON object {"ops":[...]} with these operations, in turn order:
{"op":"ADD","key":"database","statement":"Dùng PostgreSQL","kind":"decision","source":"user","turn":1,"evidence":"hệ thống dùng PostgreSQL"}
{"op":"SUPERSEDE","targetId":"F1","statement":"Dùng MongoDB, KHÔNG dùng PostgreSQL","source":"user","turn":5,"evidence":"không, bỏ PostgreSQL, dùng MongoDB"}
{"op":"RETRACT","targetId":"F3","source":"user","turn":7,"evidence":"bỏ yêu cầu realtime đi"}
{"op":"NOOP"}
Rules:
- kind is one of decision, constraint, requirement, preference, fact, proposal, hypothesis.
- Only what the USER states is a decision/constraint/requirement/preference/fact. A suggestion of the assistant is kind "proposal" with "source":"assistant"; when the user accepts it, ADD it from the user.
- "giả sử", "nếu như", "what if" ⇒ kind "hypothesis". A question is not a fact.
- The user changes their mind (A → not A, A → B, back to A) ⇒ SUPERSEDE the active fact, using its id. A partial negation ⇒ SUPERSEDE with a scoped statement ("PostgreSQL chỉ dùng cho báo cáo"). Dropped with no replacement ⇒ RETRACT.
- key: a short lowercase English topic (database, auth.method, nfr.latency); the same topic always gets the same key.
- Coding keys: code.language, code.framework (e.g. "react@18"), code.tooling, code.styling, code.forbidden, code.style, code.hint_level. Hint level: "chỉ gợi ý / đừng viết code" ⇒ "L1", "pseudo-code thôi" ⇒ "L2", "chỉ giải thích khái niệm" ⇒ "L0", "viết hết / code đầy đủ" ⇒ "L3" — write the level (L0–L3) in the statement.
- statement: short and self-contained, in the conversation's language. evidence: a quote of the turn, at most 200 characters.
- Not sure, small talk, nothing new ⇒ {"ops":[{"op":"NOOP"}]}.`;
