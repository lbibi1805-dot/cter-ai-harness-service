# Conversations API + context engineering

Bật bằng `CONVERSATION_STORE_ENABLED=true` (cần `CHAT_API_TOKEN`). Tắt = `/api/chat` chạy như cũ (client gửi `history`).
Thiết kế: `planning/planning-06112026/03-conversation-store.md`, `04-context-engineering.md`, `13 §4`; cập nhật 08/11: `05` (C4 agent flow), `08` (sources), `15` (essay), `17` (Artifact Resolver), `18` (KV cache).

## Lưu ở đâu

| Bảng / prefix | Nội dung |
|---|---|
| `conversations` | `title` (câu hỏi đầu, tự sinh), **009**: `display_title` (tên người dùng đặt; NULL = dùng `title`), `summary` + `summary_upto_seq` (auto-compact), `state` (`pendingC4`), `deleted_at`, `purge_after` |
| `messages` | `seq`, `role`, `kind` (`chat`/`c4`), `text`, `provider`, `model`, `mode`, `prompt_version` (hash prefix tĩnh thật sự gửi cho model), `ttft_ms`, `latency_ms`, `tokens_in`, `tokens_out`, `sources`; **007**: `resolved_refs` `{ids, source: ui\|rule\|aux\|ambiguous\|none, scores}`, `tokens_cached`; **008**: `intent`, `intent_confidence` |
| `artifacts` | `ordinal` (alias `[A3]`), `kind` (`user_image`, `c4_png`, `c4_puml`, `c4_spec`, `problem_brief`, `design_review`, `design_discussion`, `design_note`…), `object_key`, `caption`, `ocr_text`, `data_json`; **007**: `label`, `level`, `owner` (`user`/`assistant`), `parent_artifact_id` (chuỗi version), `version` |
| R2 `conversations/<id>/<artifactId>.<ext>` | Ảnh user gửi, PNG/PUML của C4 |

Mỗi turn chat tốn **tối đa 2 round-trip Neon**: 1 query đọc context, 1 transaction ghi (tin nhắn + artifact). Caption/OCR ảnh và auto-compact chạy nền ngay sau đó (DB còn thức).

## `POST /api/chat`

Thêm field `conversationId?` (UUID). Không có → server tạo mới. Có → server **bỏ qua `history`** và tự dựng context.
Kết quả (JSON hoặc event `done`) thêm: `conversationId`, `messageId`, `persisted` (false khi ghi DB lỗi — câu trả lời vẫn trả về).
`404` nếu conversation đã bị xoá mềm. `GET /api/chat/status` có `conversations: true` khi server hỗ trợ, và `limits.maxImages` (= `MAX_CHAT_IMAGES`, từ 14/11) để client biết số ảnh tối đa mỗi câu.

Body thêm (08/11): `refArtifactIds[]` (chip "↩ Hỏi về cái này" ở client), `mode: "essay"` hoặc câu bắt đầu `/essay [strict] [Nđ]` (Essay Mode).
Kết quả thêm: `sources[{file, heading, score|null}]` (không còn mục `## References` trong text), `timings`
(`ttftMs`, `totalMs`, `attempts[]`, `inputTokens`, `outputTokens`, `cachedTokens`, `retrievalMs`, `llmCalls?`), `artifacts[{id, alias, kind, label, level?}]`, `essay` (chỉ Essay Mode).

Context Assembler dựng prompt theo lớp. Bố cục **v2** (`PROMPT_CACHE_LAYOUT=v2`, mặc định) xếp theo thứ tự gửi ①②④③⑤⑥⑦ để prefix ổn định ăn KV cache của provider:
① system prompt tĩnh (base + citation rules + conversation rules — giống hệt byte giữa mọi hội thoại) → ② summary (turn đầu của history) →
④ các turn chưa tóm tắt → ③ artifact registry (≤ 40 dòng + kind ghim `CONTEXT_PINNED_KINDS`, đặt ở tin cuối) →
⑤ artifact gắn đúng lúc (do Artifact Resolver chọn: `refArtifactIds` > alias `[A3]` > rule chấm điểm > aux; mơ hồ → chèn 2 ứng viên và hỏi lại; "hình bạn vẽ" → `c4_png`; spec C4 cắt theo level được hỏi) →
⑥ RAG (vector + BM25 trong RAM, RRF; query = câu trước + câu hỏi + OCR ảnh; câu follow-up có đại từ được aux viết lại) → ⑦ câu hỏi + ảnh.
Bố cục **v1** (rollback): summary + registry nối vào system prompt như trước. Model được dặn mở đầu "Dựa trên [A7] …" khi dùng artifact.
Câu hỏi chỉ có ảnh: OCR trước (tối đa `AUX_SYNC_TIMEOUT_MS`) để RAG có từ khoá.

**Hot window ảnh** (08/11 chiều, note 18 bước 5): ảnh của `CONTEXT_HOT_WINDOW_TURNS` (2) cặp user/assistant gần nhất nằm **tại chỗ** trong ④ (≤ 3 ảnh/turn),
nên prefix có ảnh vẫn ổn định giữa các turn. PNG C4 trợ lý vẽ được đặt ở đầu turn user kế tiếp sau marker `[Hình [A3] do trợ lý vẽ ở lượt trước]`.
Ảnh đã có trong window không gắn lại ở ⑤. Tổng ảnh mỗi prompt ≤ `CONTEXT_MAX_PROMPT_IMAGES` (16; vượt → bỏ ảnh window cũ nhất). `0` = hành vi cũ.

**Context v2** (29/11, `planning/planning-22112026-context-engineering-v2/00-index`): hai mode context.
Body thêm `contextMode` (`full` mặc định — vắng = full, client cũ không đổi gì \| `reply`) và `replyToMessageId` (UUID của tin user **hoặc** assistant; bắt buộc với `reply`, cần `conversationId`; tin không thuộc hội thoại ⇒ `400`; gửi kèm `full` ⇒ chỉ lưu liên kết).
Kết quả/`done` thêm `userMessageId` (id tin câu hỏi) cạnh `messageId` (id tin trả lời) — hai đích của "↩ Trả lời".
`reply` ⇒ ④ chỉ gồm **chuỗi tổ tiên** của tin được trả lời (đi ngược `reply_to_message_id`, cả cặp user+assistant mỗi turn, ≤ `CONTEXT_REPLY_MAX_DEPTH` turn, chống vòng; tổ tiên đã bị compact vẫn dùng bản gốc), **không** có summary.
Mọi message trong ④ mang nhãn `[Tn]` (Tn = ⌈seq/2⌉); summary mở bằng `[T1–Tk]`. Lớp mới **⑤' CONVERSATION STATE** (sau registry, trước ⑤; cả hai mode, ledger của **cả** hội thoại):
`### Hiện hành` (fact đang hiệu lực, `[F2] (T5) database · decision: …`) / `### Đã thay đổi` (`[F1] (T1) … → thay bởi F2 ở T5`) / `[Tn] = câu hỏi hiện tại`.
Fact Ledger lưu ở `conversations.ledger` (append-only), job nền sau mỗi turn (aux model đề xuất `ADD/SUPERSEDE/RETRACT/NOOP`, code áp + kiểm). Mỗi câu trả lời lưu `context_manifest` (không chứa text prompt).
`GET /api/conversations/:id` message thêm `replyToMessageId`, `contextMode`, `contextManifest`. Migration 010 do SchemaGuard tự áp.

**Code workspace** (29/11, đợt coding — `planning/planning-22112026-context-engineering-v2/07-coding-workspace-agentic-flow`): câu hỏi coding (intent `code_guide` theo rule: code block, lỗi đã biết, tên file, từ khoá, follow-up của phiên coding) thêm lớp **⑤''** sau ⑤' — skill `skill.code.*` (+ `domain.react`) và `## WORKSPACE (rev N)`: kế hoạch, mọi file (bản hiện hành nguyên văn / outline / index + `⚠ Đã rút gọn`), Debug Journal.
File = artifact `code_file` (mỗi version 1 row); dán code kèm `path=` (```` ```tsx path=src/App.tsx ````) hoặc nói tên đúng 1 file. Sửa file: khối ```` ```lang path=<path> base=v<N> ```` chứa `<<<<<<< SEARCH`/`=======`/`>>>>>>> REPLACE` (khớp đúng 1 chỗ của vN) hoặc cả file mới; agent mode dùng tool `list_files/read_file/search_workspace/propose_patch/record_attempt/update_plan` (budget `AGENT_MAX_CODE_TOOL_CALLS`). Patch sai base / khớp ≠ 1 / vỡ ngoặc ⇒ từ chối (không tạo version), ghi `contextManifest.workspace.rejected`.
Kết quả/`done` thêm `workspaceRev`, `codeFiles[{path, version}]`, `hintLevel` (0–3, `code.hint_level` trong ledger; < 3 ⇒ không có `propose_patch`). Lệnh `/state`, `/file <path>`, `/forget <path>`, `/bug close <id>` trả lời **không gọi model** (turn kind `workspace`, ngoài history). Workspace ghi trong cùng transaction với turn (migration 011).

**Luồng Canvas** (29/11, `planning/planning-22112026-context-engineering-v2/08-canvas-flow`): với `CANVAS_CONTEXT_ENABLED=true` (+ store bật), poller `[CFH:REQUEST]` dùng **cùng** context engineering như `/api/chat` — hội thoại server = UUID v5 của `canvas:{account}:{conversation id}`, lượt đầu seed bằng các cặp REQUEST/REPLY đã có trên Canvas, lệnh `/state /file /forget /bug` trả lời không gọi model. Entry không đổi (client đăng lên Canvas, backend poll). Mode `reply` (↩) chưa có trên Canvas.

**PlantUML trong câu trả lời** (08/11 chiều): `@startuml…@enduml` trần được bọc fence ```` ```plantuml ```` (text `done`/đã lưu; delta stream giữ nguyên);
khối PlantUML được lưu thành artifact `c4_puml` của tin trợ lý (version +1 khi turn nói về một thiết kế đã có). Client xem trước bằng `POST /api/c4/render`.

## `POST /api/chat/images` (upload-first, 08/11 chiều)

Auth `CHAT_API_TOKEN`. Body raw `image/*` (1 ảnh) hoặc JSON `{images:[{data, mimeType?}]}` (≤ `MAX_CHAT_IMAGES`, body ≤ `CHAT_MAX_BODY_MB`).
Mime xác định từ magic bytes (PNG/JPEG/GIF/WebP); PNG/JPEG cạnh dài > 2048 px thu về 1568 px. Lưu `tmp/uploads/<imageId>`; metadata **chỉ trong RAM** (0 query Neon).
Trả `{images:[{imageId, mimeType, bytes, width?, height?}]}`; 400 (không phải ảnh / rỗng / quá số ảnh), 413, 503 (không có token hoặc object storage).
`/api/chat` và `/api/c4` nhận `imageIds[]` (tính chung vào `MAX_CHAT_IMAGES`; id lạ/hết hạn → 400). Ảnh đã dùng bị xoá sau khi trả lời xong;
ảnh quá `CHAT_UPLOAD_TTL_MS` (1 giờ) được quét khi có upload mới (≤ 1 lần/phút, không timer); lifecycle R2 `tmp/` 1 ngày dọn phần sót.
Client mới upload trước, gặp server cũ (404/405) thì gửi base64 `images` như cũ.

## `POST /api/c4`, `POST /api/c4/resume`

`/api/c4` nhận thêm `conversationId?` và `images?` (ảnh đề, đưa cho architect). Khi store bật, mỗi lần vẽ thuộc một conversation
(tạo mới nếu không gửi) và trả `conversationId`, `messageId`. Kết quả lưu thành artifact `c4_spec`, `c4_png`, `c4_puml` và một
message tóm tắt các element. Phiên đang chờ trả lời lưu ở `conversations.state.pendingC4` → **restart server vẫn resume được** (trong TTL 15 phút). Từ 08/11 chiều ảnh của request được stage ở `tmp/c4-pending/<sessionId>/<n>.<ext>`, key ghi vào `pendingC4.imageKeys` trong **cùng** lần ghi state (không thêm write Neon); resume nạp lại khi RAM không còn, xoá khi resume/hết hạn.

Từ 08/11 (C4 agent flow): body thêm `images` (≤ 10; `description` tuỳ chọn khi có ảnh), `review`, `intent` (`auto|generate|review|generate_and_review|revise`), `refArtifactIds`.
Intent Router (rule → aux) chọn workflow; Extract tạo `problem_brief`, gap analysis hỏi ≤ 3 câu (event `clarify`), Revise tạo `c4_spec` mới với `parent_artifact_id` + `version+1`,
Review ghi artifact `design_review`. Từ 08/11 chiều body nhận thêm `imageIds[]` (từ `POST /api/chat/images`). Event stream mới: `intent`, `brief`, `clarify`, `review_delta`, `review_done`; `done` thêm `intent`, `brief`, `review`, `artifacts`, `criticNotes` (`confirmation` cũ giữ nguyên).

Từ 13/11 (plan 04/05 12/11): sau critic có bước **bàn luận thiết kế** T1–T7 (cloud, triển khai, chịu lỗi, giám sát, multi-tenancy, bảo mật, instance) — event `discussion_delta {text}`, `discussion_done {discussion: {markdown, artifactId?, alias?}}`, `done.discussion`, artifact `design_discussion`. Chạy cả khi `fast`; body `noDiscussion: true` bỏ qua (hoặc `C4_DESIGN_DISCUSSION_ENABLED=false`). Event `level` thêm `connectivity: {errors[], warnings[]}` với mỗi mục `{code, message, elementIds[]}`; code: `ORPHAN_ELEMENT`, `DISCONNECTED_GRAPH`, `DB_WITHOUT_OWNER`, `QUEUE_ONE_SIDED` (error, đã qua vòng repair) và `SERVICE_WITHOUT_DB`, `SHARED_DB`, `GATEWAY_COVERAGE`, `COMPONENT_NO_OUTBOUND`, `MISSING_INSTANCES` (warning). Spec element có thêm `instances` (`"3"`, `"2..10"`, `"auto"`) và `scaling`. `brief` (artifact `problem_brief`) có thêm `tenancySignals`, `cloudScope`, `scaleHints`; slot clarify mới `tenancy`, `deployment_target`.

## Quản lý

Auth: `Authorization: Bearer <CHAT_API_TOKEN>` (client) **hoặc** `Bearer <ADMIN_TOKEN>` (monitoring UI, trang Chats). Purge (`?hard=true`) chỉ nhận `ADMIN_TOKEN`.

| Endpoint | Hành vi |
|---|---|
| `GET /api/conversations?limit=20&cursor=&deleted=false` | Danh sách (mới nhất trước, keyset `updated_at DESC, id DESC`); `limit` 1–100 (mặc định 20); `deleted=true` = thùng rác. Trả `{conversations:[{id, title, titleSource, updatedAt, deletedAt, purgeAfter, pending[]}], nextCursor}` — `nextCursor` null ở trang cuối; truyền lại nguyên văn qua `?cursor=` để lấy trang sau. Cursor hỏng → `400 {error:"invalid_cursor"}` |
| `GET /api/conversations?pending=c4` | Chỉ hội thoại có phiên C4 đang chờ trả lời; mỗi item có `pending[]` |
| `PATCH /api/conversations/:id` | Body `{title: string \| null}`. Đổi tên (trim, gộp khoảng trắng, bỏ ký tự điều khiển, 1–80 ký tự); `null` hoặc `""` = về tên tự sinh. Trả `200 {id, title, titleSource}`; `400 {error:"invalid_title"}`; `404` khi không có hoặc đã xoá mềm. **Không** đổi `updatedAt` (không nhảy lên đầu list) |
| `GET /api/conversations/:id?messages=40` | Như dưới nhưng chỉ N tin mới nhất (1–500). Không truyền `messages` = 500 như cũ |
| `GET /api/conversations/:id/messages?beforeSeq=&limit=40` | Tin cũ hơn `beforeSeq` (không truyền = trang mới nhất), `limit` 1–500 (mặc định 40). Trả `{messages, artifacts, hasMoreMessages, oldestSeq}`; `artifacts` chỉ gồm artifact của các tin trả về (cùng shape, có `url`) |
| `GET /api/conversations/:id` | `title` (= `COALESCE(display_title, title)`), `titleSource` (`user`\|`auto`), `hasMoreMessages`, `oldestSeq` + messages + artifacts (mọi artifact, chỉ metadata) (kèm `url` presigned 10 phút, hoặc link `/artifacts/:artifactId` khi dev không có R2). Thêm `state.pendingC4` (đã lọc); message `resolvedRefs`, `tokensCached`, `intent`, `intentConfidence`; artifact `label`, `level`, `owner`, `parentArtifactId`, `version` |
| `GET /api/conversations/:id/artifacts/:artifactId` | Bytes của artifact |
| `DELETE /api/conversations/:id` | Xoá mềm → `204` (gọi lại vẫn `204`). File R2 giữ lại để khôi phục |
| `POST /api/conversations/:id/restore` | Khôi phục trong `CONVERSATION_PURGE_DAYS` ngày; `404` nếu đã purge |
| `DELETE /api/conversations/:id?hard=true` | Purge ngay. Cần `Authorization: Bearer <ADMIN_TOKEN>` |

Mỗi lời gọi list / rename / detail / messages / artifact bytes = **1 query Neon** (list lấy `limit + 1` hàng, không `COUNT(*)`; artifact bytes dùng 1 JOIN nhẹ, không tải lại 500 tin).
Client mới (13/11, plan 07): sidebar tải 3 mục, "Xem thêm" 20 mục/lần, detail `?messages=40` + "Tải tin cũ hơn"; các con số này là hằng số phía client.

Purge tự động: chạy ké sau một turn đã ghi DB, tối đa 1 lần/24 h, tối đa 50 conversation; xoá prefix R2 trước rồi mới xoá row.

## Biến môi trường

`CONVERSATION_STORE_ENABLED` (false), `CONVERSATION_PURGE_DAYS` (30), `CONTEXT_KEEP_RECENT_TURNS` (6),
`CONTEXT_COMPACT_THRESHOLD_TOKENS` (12000), `AUX_PROVIDER` (gemini), `AUX_MODEL` (gemini-3.1-flash-lite), `AUX_SYNC_TIMEOUT_MS` (15000).
Aux model không có key → không caption/OCR/compact (history bị cắt như cũ).
Từ 08/11: `PROMPT_CACHE_LAYOUT` (v2), `ARTIFACT_RESOLVER_MODE` (rules+aux; `off` = hành vi cũ), `ARTIFACT_RESOLVER_MIN_SCORE` (2.5), `ARTIFACT_RESOLVER_MARGIN` (1.0),
`ARTIFACT_RESOLVER_AUX_TIMEOUT_MS` (1500), `CONTEXT_PINNED_KINDS` (c4_spec,problem_brief,design_review,design_note). Migration 007/008 do SchemaGuard tự áp.
Từ 13/11: không có biến mới; migration 009 (`display_title`, index `conversations_active_updated_id_idx`) do SchemaGuard tự áp.
Từ 08/11 chiều: `CONTEXT_HOT_WINDOW_TURNS` (2; `0` = rollback), `CONTEXT_MAX_PROMPT_IMAGES` (16), `CHAT_UPLOAD_TTL_MS` (3600000).
Từ 29/11 (context v2): `CONTEXT_LEDGER_ENABLED` (true; rollback), `CONTEXT_LEDGER_TRIGGER` (always \| cue), `CONTEXT_LEDGER_MAX_FACTS` (120), `CONTEXT_LEDGER_RENDER_ACTIVE` (40), `CONTEXT_LEDGER_RENDER_CHANGED` (15), `AUX_LEDGER_TIMEOUT_MS` (60000), `CONTEXT_REPLY_ENABLED` (true; rollback), `CONTEXT_REPLY_MAX_DEPTH` (8), `CONTEXT_MANIFEST_ENABLED` (true). Migration 010.
Từ 29/11 (đợt coding): `CODE_WORKSPACE_ENABLED` (true; rollback), `CODE_WORKSPACE_MAX_FILES` (40), `CODE_FILE_MAX_CHARS` (60000), `CODE_FOCUS_MAX_CHARS` (24000), `CODE_STATE_WAIT_MS` (1500), `CODE_DEBUG_RENDER_ATTEMPTS` (10), `CODE_DEBUG_MAX_FAILED` (3), `AGENT_MAX_CODE_TOOL_CALLS` (8). Migration 011.
Từ 29/11 (luồng Canvas): `CANVAS_CONTEXT_ENABLED` (false; cần `CONVERSATION_STORE_ENABLED=true` + `CHAT_API_TOKEN`).
