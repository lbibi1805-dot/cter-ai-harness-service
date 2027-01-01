# Thay đổi: Index vault không còn lỗi "maximum input length is 8192 tokens" (01/01/2027)

> Trạng thái: **chưa commit, chưa deploy** · Không env mới, không đổi schema

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | Note `.excalidraw.md`: `chunkDocument` chỉ index phần chữ (Text Elements), bỏ khối `## Drawing` (`json` / `compressed-json`) | Khối JSON không có dòng trống nên trước đây thành một chunk khổng lồ → API embedding từ chối → file `failed`. File gốc trên R2 không đổi |
| 2 | Đoạn văn ước lượng > `PARAGRAPH_MAX_TOKENS` (2000) được cắt thành mảnh ≤ `CHUNK_MAX_TOKENS` (800): ưu tiên xuống dòng, rồi khoảng trắng, rồi cắt cứng | Đoạn ngắn hơn giữ nguyên để chunk id của file đã index không bị lệch |

Sau khi deploy: bấm **Reindex** để chạy lại file `failed`. Note Excalidraw đã index từ trước vẫn giữ vector của phần drawing cho tới khi xoá + upload lại.

Kiểm tra: 6 test mới trong `markdownChunker.test.ts`; chạy chunker trên 3143 note thật: chunk dài nhất 8056 ký tự, 0 chunk drawing.

# Thay đổi: Covestro interview stream câu trả lời + chữ đầu tiên nhanh hơn (01/01/2027)

> Trạng thái: **chưa commit, chưa deploy** · Plan: `planning/planning-31122026-covestro-interview-skill/` · Không env mới

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `runSkill` / `PromptedAgentService` nhận `stream`; `/api/chat` có `skill` gửi `delta` + `progress` như agent thường | Trước đó nhánh skill không truyền `stream` nên client nhận cả câu một lần. Agent lỗi giữa chừng → `reset` rồi trả lời bằng đường thường |
| 2 | `SkillHandler.lowLatency` → `AgentRunRequest.lowLatency`: không ép gọi tool (bỏ qua `AGENT_MIN_TOOL_CALLS`), gửi `OPENAI_REASONING_EFFORT` | Chỉ Covestro bật. Tool vẫn có sẵn; agent thường và quiz không đổi. Effort chỉ gửi ở đường OpenAI direct (Responses API) |
| 3 | Context Covestro: đọc file song song, biên dịch sẵn lúc khởi động | Không cache prompt khi có lỗi đọc storage |
| 4 | `done.timings` cho lượt skill (`ttftMs`, `totalMs`, token) + `ttft` trong log | Cloak hiện "TTFT · tổng" ở footer |

Đo `gpt-6-astra`, context giả ~24k token, tool giả, 3 câu: chữ đầu tiên **3.7 / 1.2 / 1.0 s** (cách cũ 9.1 / 7.0 / 5.1 s); viết xong cả câu 11.6–17.7 s (cũ 16.5–21.2 s). Chưa đo trên Render với vault thật.

Test mới: `chatSkillStream.test.ts`, `covestroInterview.handler.test.ts`, 1 test trong `openaiResponsesToolModel.adapter.test.ts`.

# Thay đổi: Quiz trace `POST /api/quiz/answer?trace=1` (12/12/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-07122026-quiz-answer-agent/04-trace-view.md` · Không env mới

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `?trace=1` (hoặc `true`) → body `{ result: <body 200/422 như cũ>, trace: { total_ms, read, gate, answer, check } }`, status giữ nguyên | Không bật → contract không đổi |
| 2 | Trace **chỉ với `ADMIN_TOKEN`**: token khác hoặc server không đặt `ADMIN_TOKEN` → **403** (fail-closed) | Lỗi mới `ForbiddenError` / `ErrorCode.FORBIDDEN` → 403 trong `shared/errors` + `httpErrorStatus.constants.ts` |
| 3 | `QuizAnswerService.answer(request, options)` luôn dựng `trace` (JSON stage ①, gate, text thô + tool step của agent, kiểm tra cuối, thời gian từng bước); mapper chỉ gửi khi được yêu cầu | `QuizAgentReply.steps` mới (adapter map từ `AgentRunResult.steps`) |
| 4 | OpenAPI: tham số `trace`, response 403 | `quizOpenApi.constants.ts` |

Test: `tests/unit/modules/quiz/quiz.routes.test.ts` thêm TR1–TR4 + trace single-shot; quiz + shared 197/197 pass. Toàn bộ unit: 1341/1345 — 3 test dataset/polling timeout khi chạy song song (chạy riêng pass), `promptSources` báo `system-prompt.md` lỗi thời (có sẵn, không liên quan).

# Thay đổi: Lưu file dữ liệu gửi kèm câu hỏi trên user message (`messages.attachments`, migration 012) (01/12/2026)

> Trạng thái: **chưa commit** · Không có plan riêng (yêu cầu trực tiếp 01/12) · Không env mới

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | Migration **`012_message_attachments.sql`**: `messages.attachments JSONB` (nullable) | SchemaGuard tự áp lúc khởi động; chỉ thêm cột, code cũ chạy được trên schema mới |
| 2 | `POST /api/chat` có `datasetIds` ⇒ user message lưu `[{kind:"dataset", name, datasetId, tables, rows}]` (chỉ các id **của request này**, theo thứ tự, bỏ id trùng/không còn) | `chat/application/helpers/chatAttachments.helper.ts` → `ChatTurnOutcome.userAttachments` → `TurnRecordInput.userAttachments` → `NewMessage.attachments` |
| 3 | `GET /api/conversations/:id` và `/messages` trả thêm `messages[].attachments` (`null` với tin khác) | Cloak vẽ lại chip file trong bubble khi mở hội thoại từ lịch sử |
| 4 | **Chỉ để hiển thị:** context assembler **không** đọc cột này, prompt và `prompt_version` không đổi | Model vẫn thấy dataset qua module dataset như trước |

Test: `tests/unit/modules/context/messageAttachments.test.ts` (helper + lượt chat thật trên PGlite **và** in-memory store → `ConversationService.get`). Toàn bộ suite: 1316/1318 pass; 2 test dataset (`queryModel` DDL trên PGlite, `.csv.gz` 60k dòng) timeout khi chạy song song toàn bộ suite, chạy riêng thì 38/38 pass — không liên quan thay đổi này.

# Thay đổi: Harness → Watchy push qua WebSocket (`/ws/device`, `/ws/admin`, `/api/devices*`) (30/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-30112026-watchy-socket-push/` (P1 + P2 + P4 code; P3 dev Render và đo pin P0b/AC12 còn chờ thiết bị/người dùng)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **Module mới `src/modules/device-push`** (DDD): domain (frame parser, `toDeviceAscii`, token parser + so sánh constant-time), application (`DevicePushHub` — session/mailbox/seq theo device, `DeviceEventBus` — ring live log), infrastructure (`WsSocketAdapter`), presentation (`DeviceGateway`, controller, routes) | Toàn bộ trong RAM, **không** import Neon/R2/Pinecone. Chỉ chạy 1 instance |
| 2 | **`HttpServer` nhận `UpgradeHandler[]`** (`shared/http/interfaces/upgrade.interface.ts`): `server.on('upgrade')` → handler đầu tiên khớp path; path khác bị `destroy`. `close()` đóng socket WS trước | Tham số thứ 4, tuỳ chọn → caller cũ không đổi |
| 3 | **`wss /ws/device`**: frame đầu `hello {deviceId, token, lastSeq, epoch?, fw, batt, rssi}` trong `DEVICE_PUSH_HELLO_TIMEOUT_MS`, sai → close 4401. `welcome {serverTime, heartbeatSec, replay, epoch}` rồi replay mailbox. `msg {seq,id,text,textAscii,ttlSec,vibrate}` → `ack {seq}` (ack cộng dồn). `status`, `bye`, `cmd {sleep|redraw}`. Server gửi `closing {code}` ngay trước mọi lần đóng chủ động (thư viện firmware không thấy mã close) | Close: 4001 kick · 4003 block · 4401 auth · 4409 bị thay · 1001 restart. Frame vào > 1 KB bị `ws` đóng 1009. Ping RFC 6455 mỗi `heartbeatSec`, mất pong → cắt |
| 4 | **`epoch`** (id lần boot hub): `lastSeq` trong `hello` chỉ được tính là đã ack khi cùng epoch — sau restart seq đếm lại từ 1 | Không có trong 02 §2 bản đầu; thêm khi implement |
| 5 | **`wss /ws/admin`**: frame đầu `auth {token: ADMIN_TOKEN}` → `ready {epoch, devices, events}` rồi `event {…}` liên tục. Fail-closed: không đặt `ADMIN_TOKEN` thì 503 | Tối đa 8 socket admin |
| 6 | **REST admin** (Bearer `ADMIN_TOKEN`): `GET /api/devices`, `GET /api/devices/events?limit=`, `POST /api/devices/:id/messages` (202), `/disconnect`, `/block`, `/unblock`, `/commands` (409 khi offline) | Thiếu `DEVICE_PUSH_TOKENS` → mọi route 503, upgrade 503 |
| 7 | Config reader `devicePushConfig.reader.ts` + `/api/config` hiện `DEVICE_PUSH_ENABLED`, `DEVICE_PUSH_DEVICES` (chỉ id), các giới hạn — **không** bao giờ hiện token | `render.yaml`, `.env.example` |
| 8 | Dependency mới: `ws@8.21.3` (pin chính xác, vốn đã có trong lock qua puppeteer), dev `@types/ws@8.18.1` | |
| 9 | **Công tắc bật/tắt trên monitoring**: `GET/POST /api/devices/switch {active}` (Bearer). Tắt ⇒ đóng mọi socket đồng hồ mã **4503** (firmware chờ 5 phút), từ chối `hello` mới (4503), dừng timer ping, `messages`/`commands` trả 503; event `push.disabled` / `push.enabled`. Trạng thái trong RAM, restart ⇒ bật lại | Thẻ "Đẩy tin Watchy" ở tab Watchy + Control Center |

**Biến môi trường mới**: `DEVICE_PUSH_TOKENS` (**secret**, công tắc; `deviceId:token,…`, token ≥ 32 ký tự), `DEVICE_PUSH_HEARTBEAT_SEC` (120), `DEVICE_PUSH_HELLO_TIMEOUT_MS` (5000), `DEVICE_PUSH_MAILBOX_SIZE` (20), `DEVICE_PUSH_MESSAGE_TTL_SEC` (3600), `DEVICE_PUSH_MAX_TEXT_BYTES` (512), `DEVICE_PUSH_ADMIN_LOG_SIZE` (200).

**Kiểm thử**: `tests/unit/modules/device-push/` — domain (5), hub với fake socket + fake clock (10: replay, epoch, 4409, kick/block/unblock, TTL, mailbox đầy, command, shutdown), socket thật trên port 0 (6: AC1–AC7, frame quá cỡ, path lạ, REST không token). 23/23 xanh; `tsc` đạt. Full suite: 130/133 file xanh khi chạy song song — 3 test dataset (có từ trước, không liên quan) timeout 5 s khi máy bận, chạy riêng 40/40 xanh. Smoke với `.env` dev thật: hello → welcome → msg → ack.

---
# Thay đổi: Dataset theo luồng + IR dạng cột + truy vấn theo chunk, công tắc trên monitoring (30/11/2026)

> Trạng thái: **chưa commit** · Sub-plan: `planning/planning-29112026-tabular-ingest-eda/06-streaming-columnar.md` (người dùng duyệt "lập sub plan xong làm luôn"; công tắc monitoring theo yêu cầu 30/11)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **IR dạng cột** (`domain/ir/columnChunk.ts`): số `Float64Array`, bool `Int8Array`, còn lại dictionary theo chunk + `Int32Array`; text gốc chỉ lưu thưa khi khác giá trị chuẩn | Chunk `ir/<thế hệ>/<bảng>/<n>.json.gz`, manifest `irVersion: 2` + `irGeneration`; dataset v1 (`*.jsonl.gz`) vẫn đọc được tới hết TTL |
| 2 | **Ingest theo luồng** (`domain/ir/tableBuilder.ts`): 3 lượt trên nguồn — A cấu trúc (`StructureScanner`, vài byte/dòng), B kiểu (`ColumnTypeTally`, HyperLogLog khi > 2048 giá trị), C chuẩn hoá → chunk ghi R2 ngay | Cùng luật header/tiêu đề/nhiều bảng/dòng tổng/`_extra` như 29/11 (test cũ xanh nguyên) |
| 3 | **Nguồn byte** (`infrastructure/byteSource.ts`): `.gz` và file trong `.zip` giải nén lại mỗi lượt (không giữ bản giải nén); bộ giải mã text theo luồng (iconv, TCVN3, VNI, NFC, CRLF không bị cắt giữa khúc) | `bz2` vẫn trong RAM, trần 100 MB |
| 4 | **Reader**: CSV (csv-parse ghi từng khúc), JSON/JSONL (bộ quét tách bản ghi `jsonScanner.ts`), **XLSX tự đọc XML theo luồng** (`ooxml-stream`, thay exceljs: sharedStrings, styles ngày, merge, sheet ẩn, công thức cache, 1900/1904), Parquet theo lô 10k | SheetJS / Arrow vẫn trong RAM — trần `DATASET_MAX_ROWS_IN_MEMORY` |
| 5 | **Profiler nhiều lượt trên chunk**: đếm/moment/ngày/độ dài chính xác trên mọi dòng; phân vị/distinct/tương quan trên mẫu seed cố định; trùng dòng + kiểm unique chính xác bằng `HashSet64` (16 byte/giá trị) | Bảng ≤ mẫu: số liệu y hệt bản 29/11 |
| 6 | **Tool theo chunk**: aggregate cộng dồn theo nhóm (median/p90 > 100k giá trị/nhóm ⇒ mẫu, đánh dấu `approximate`), sample/chart 1–2 lượt, relations đọc theo chunk, join bảng phải ≤ 200k dòng; cache chunk LRU theo MB | |
| 7 | **Công tắc monitoring**: `GET /api/dataset-admin/status` (RAM, ingest đang chạy, lần ingest gần nhất, heap đỉnh, cache) + `POST /api/dataset-admin/active {active}` — `ADMIN_TOKEN`; lưu R2 `datasets/_settings.json`, đọc lại khi khởi động. Tắt ⇒ `/api/datasets*` 503, chat/Canvas như `DATASET_ENABLED=false`, lệnh `/inspect…` trả 1 dòng giải thích | Monitoring: thẻ "Dữ liệu bảng" ở Control Center |
| 8 | `scripts/bench-dataset-ingest.ts` (đo RAM/thời gian offline, storage đĩa tạm) | |

**Biến môi trường** (đều có mặc định): đổi mặc định `DATASET_MAX_ROWS` **200000 → 1000000**, `DATASET_CHUNK_ROWS` **5000 → 50000**; mới `DATASET_MAX_ROWS_IN_MEMORY` (200000), `DATASET_CACHE_MB` (64). Không secret mới (`ADMIN_TOKEN` đã có).

**Đo (30/11, offline, Node 24, `--max-old-space-size=200`)**:

| Case | 29/11 (trước) | 30/11 (sau) |
|---|---|---|
| CSV 200k × 10 (13.9 MB) | ~6 s · IR ≈ 130 MB heap | 10.4 s · heap đỉnh 139 MB (gồm rác chưa GC) |
| CSV 350k × 10 (24.4 MB) | ~10 s · ≈ 250 MB heap | 15.7 s · 119 MB |
| CSV 1M × 10 (.gz 12.8 MB) | không chạy được trên 512 MB | 51.6 s · 134 MB; **vẫn xong với old-space 120 MB** (heap đỉnh 70 MB) |
| XLSX 300k (40.7 MB) | exceljs: 100k dòng ≈ 100 MB | 24.3 s · 88 MB |
| Tool (aggregate tháng + sample + histogram) 1M dòng | — | 7.8 s · 132 MB (cache 64 MB) |

Đổi lại: ingest chậm hơn ~1.6× ở cỡ nhỏ (3 lượt parse thay cho 1). RAM đỉnh không còn tăng theo số dòng.

**Kiểm thử**: thêm `tests/unit/modules/dataset/streaming.test.ts` (XLSX stream = SheetJS trên 8 fixture, bộ quét JSON với mọi điểm cắt, bộ giải mã theo luồng = giải mã nguyên file cho 22 encoding, sketch, độc lập cỡ chunk 1/7/50k, gzip 60k dòng, trần giải nén, công tắc); test cũ chạy với chunk 7 dòng (mọi bảng nhỏ đi qua nhánh nhiều chunk), cũng xanh với chunk 1 và 50 000. Toàn bộ suite **1292/1292** xanh; `tsc` / build / `prompts:check` đạt.

---

# Thay đổi: Ingest dữ liệu bảng (mọi encoding · mọi định dạng) → Inspect → EDA → Data modelling (29/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-29112026-tabular-ingest-eda` (P0–P5, Q1–Q10 duyệt theo đề xuất; Q9 hộp chọn file: defer 29/11 → cloak 30/11, xem `planning/planning-30112026-file-dialog-cloak/00-index.md`) · API: `docs/repositories/cter-ai-harness-service/API_DATASETS.md` (workspace) · Handoff: `planning/planning-29112026-tabular-ingest-eda/handoff/01-prod-rollout.md`

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | Module DDD mới `src/modules/dataset` (domain / application / infrastructure / presentation, `index.ts` chỉ wiring) | `DATASET_ENABLED=false` mặc định ⇒ mọi luồng cũ không đổi |
| 2 | **Ingest**: format detector theo magic bytes (không tin đuôi), reader CSV/TSV/PSV/fixed-width, exceljs (xlsx/xlsm), SheetJS CE 0.20.3 (xls/xlsb/ods/fods/numbers/XML 2003/HTML), JSON/JSONL, Parquet (`hyparquet`), Arrow/Feather (`apache-arrow`), zip/gz/bz2 | SAS/SPSS/Stata/Access/SQLite ⇒ lý do + gợi ý (P6). PDF/ảnh/Word ⇒ không phải bảng (luồng cũ) |
| 3 | **Encoding**: BOM → UTF-8 → UTF-16/32 không BOM → UTF-8 có vài byte hỏng → chardet + bảng mã thử (chấm điểm theo từ) → TCVN3/VNI (bảng riêng) → NFC; `encoding=` / `dataset_reingest` để ép | 22 fixture encoding đọc đúng chuỗi mong đợi (AC1b) |
| 4 | **An toàn**: `DATASET_MAX_BYTES`, zip bomb (tổng giải nén + tỉ lệ nén, bzip2 có trần output), độ sâu nén, `.xlsm` đọc dữ liệu bỏ VBA, không bao giờ chạy công thức (`=HYPERLINK` chỉ đọc giá trị cache), XML không resolve entity, file mật khẩu/thực thi giả đuôi ⇒ từ chối có lý do | AC2 |
| 5 | **Cấu trúc + kiểu**: dòng tiêu đề, header 1–2 dòng (merged), nhiều bảng/sheet, dòng tổng, dòng lệch cột ⇒ `_extra`; số VN/quốc tế theo cột, ngày dd/mm/mm/dd (mơ hồ ⇒ dd/mm + cảnh báo), serial Excel 1900/1904 (sửa 2 lỗi của exceljs: ngày trước 01/03/1900 lệch 1 ngày, bỏ qua `date1904="true"`), %, tiền, bool, mã có số 0 đầu | |
| 6 | **Inspect** (không LLM): profile code (Welford, phân vị, histogram FD, IQR, skewness, Pearson/Spearman, Cramér V, entropy, biến thể chính tả, tháng thiếu, khoá ứng viên, dòng/cột trùng bằng hash) + `inspect.md` + histogram PNG + **cell pandas "Vấn đề → Giải pháp → Cell Python"** | Cache trên R2; cùng bytes ⇒ không parse lại (AC4) |
| 7 | **EDA / modelling**: 7 tool agent `dataset_*` (nhóm budget `DATASET`), DSL aggregate an toàn (không SQL), chart PNG theme tối chitah (Inter + fallback tiếng Việt), relations PK/FK/cardinality/FD + ERD PlantUML + DDL Postgres (chạy được trên PGlite); prompt `prompts/skills/dataset/{context,eda,model}.md` | Hậu kiểm số trong câu trả lời ⇔ output tool (log `warn`) |
| 8 | **API**: `POST /api/datasets` (file thô), `GET /api/datasets/:id`, `/inspect`, `/charts/:chartId`; `/api/chat` nhận `datasetIds`, `task`, lệnh `/inspect /eda /model`; trả `datasets[]`, `charts[]`; `/api/chat/status` thêm `datasets` | `CHAT_API_TOKEN` |
| 9 | **Canvas**: poller ingest attachment bảng, đọc header `task:`, upload chart vào Canvas + `attachment_ids[]` trên REPLY (`ConversationGateway.uploadAttachment`, tuỳ chọn) | |
| 10 | **Giữ context hội thoại**: dataset gắn hội thoại (chat: conversationId; Canvas: UUID v5 như context server) qua index R2 `datasets/_conversations/` — câu hỏi sau không cần đính kèm lại | Thay artifact Neon `DATASET_*` của plan bằng index R2 (AC9: không query Neon mới) |
| 11 | **Lưu trữ**: `ObjectPrefix.DATASETS` (`datasets/`), TTL sweep (`DATASET_TTL_DAYS`); `/api/storage/stats` thêm prefix `datasets/` | R2 chính, không Neon/Pinecone |
| 12 | `AgentToolName` + 7 tool, `ToolBudgetGroup.DATASET`, `AgentLimits.maxDatasetToolCalls` | `AGENT_MIN_TOOL_CALLS` tính cả tool dataset |
| 13 | Dependency: `csv-parse 7.0.3`, `exceljs 4.4.0`, `iconv-lite 0.7.3`, `chardet 2.2.0`, `hyparquet 1.33.0`, `apache-arrow 21.2.0`, `fflate 0.8.3`, `seek-bzip 2.0.0`, `xlsx 0.20.3` (CDN SheetJS); dev `hyparquet-writer 0.18.0` | `npm audit`: mới chỉ `exceljs → uuid@8` (moderate, chỉ v3/v5/v6 có `buf` — exceljs dùng v4) |
| 14 | `Dockerfile` copy `assets/` (font Inter cho chart); `render.yaml` `DATASET_ENABLED=false`; `.env.example` khối `DATASET_*` | |
| 15 | Fixture `tests/fixtures/datasets/` (86 file: mọi định dạng, 22 encoding, file nguy hiểm/không hỗ trợ) sinh bằng `npx tsx scripts/generate-dataset-fixtures.ts` | |

**Biến môi trường mới** (đều có mặc định, không secret): `DATASET_ENABLED` (`false`), `DATASET_MAX_BYTES` (25 MB), `DATASET_MAX_UNZIPPED_BYTES` (200 MB), `DATASET_MAX_COMPRESSION_RATIO` (100), `DATASET_MAX_ARCHIVE_DEPTH` (2), `DATASET_MAX_SHEETS` (20), `DATASET_MAX_ROWS` (**200000** — hạ từ 500k sau khi đo RAM, Q4), `DATASET_MAX_COLUMNS` (500), `DATASET_MAX_CELL_CHARS` (2000), `DATASET_CHUNK_ROWS` (5000), `DATASET_PROFILE_SAMPLE_ROWS` (100000), `DATASET_TYPE_CONFIDENCE` (0.95), `DATASET_QUERY_MAX_ROWS` (200), `DATASET_QUERY_MAX_GROUPS` (10000), `DATASET_MAX_CHARTS_PER_ANSWER` (4), `DATASET_MAX_PER_REQUEST` (5), `DATASET_TTL_DAYS` (30), `DATASET_MAX_CONCURRENT_INGEST` (**1**), `DATASET_INSPECT_CHARTS` (3), `DATASET_AGENT_MAX_TOOL_CALLS` (10).

**Chi phí**: Neon **0 query mới**; R2: ingest = vài PUT (raw, chunk, manifest, profile, inspect, chart), câu hỏi sau = vài GET (manifest, profile; IR chỉ khi tool đọc). LLM: `/inspect` 0 call.

**Đo RAM (29/11)**: CSV 14 MB / 200k dòng × 10 cột ≈ 6 s, IR ≈ 130 MB heap; 350k dòng ≈ 250 MB ⇒ mặc định 200k dòng + 1 ingest/lần cho Render 512 MB. Chưa stream theo chunk (IR dạng cột / DuckDB để P6).

**Kiểm thử**: 10 file test mới (`tests/unit/modules/dataset/*`, `tests/e2e/datasetApi.e2e.test.ts`, + budget dataset trong `agentRunner.service.test.ts`); toàn bộ suite unit + e2e dataset **1238/1238** xanh, `tsc` / build / `prompts:check` / kiểm barrel đạt.

---

# Thay đổi: Context v2 trên luồng Canvas (poller `[CFH:REQUEST]`) (29/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-22112026-context-engineering-v2/08-canvas-flow` · Entry **không đổi**: client vẫn đăng REQUEST lên Canvas, backend vẫn poll

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `ConversationPoller` trả lời bằng cùng pipeline với `/api/chat` khi bật `CANVAS_CONTEXT_ENABLED`: `turns.begin` → model (hoặc trả lời thẳng lệnh `/state /file /forget /bug`) → `addReply` → `turn.finish` | Trước đây prompt chỉ có câu hỏi + đính kèm. Giờ có `[Tn]`, Fact Ledger, artifact, compaction, code workspace, tool code (agent mode), manifest |
| 2 | Hội thoại server = UUID v5 của `canvas:{account index}:{conversation id}` (`canvasConversationUuid`) | Tất định, không cần client gửi thêm gì |
| 3 | Lượt đầu của một hội thoại Canvas đã có trước: seed history bằng các cặp REQUEST/REPLY `done` trên Canvas (`answeredTurnsBefore`) | Ghép cặp dùng chung `matchReplies` với `findPendingRequests` (hành vi cũ giữ nguyên, 82 test cũ xanh) |
| 4 | `begin` lỗi / hội thoại đã xoá mềm trên server ⇒ trả lời như cũ; post reply lỗi ⇒ không ghi turn (retry trả lời 1 lần) | Không bao giờ mất request Canvas |
| 5 | Sửa lỗi `renderWorkspace`: file không có trong thứ tự focus không được liệt kê (làm `/state` trả danh sách file rỗng, cả trên `/api/chat`) | I5 "không cắt im lặng"; thêm assertion vào test flow |
| 6 | `render.yaml`, `.env.example`: `CANVAS_CONTEXT_ENABLED` | |

**Biến môi trường mới:** `CANVAS_CONTEXT_ENABLED` (mặc định `false`). Cần kèm `CONVERSATION_STORE_ENABLED=true` + `CHAT_API_TOKEN` (store chỉ bật khi có token) + Neon (`VAULT_STORAGE_PROVIDER=postgres-r2`, `DATABASE_URL`). Thiếu store ⇒ log `warn`, Canvas vẫn trả lời như cũ.

**Chi phí:** mỗi request Canvas được trả lời = 1 read + 1 transaction Neon (+ ghi ledger nền). Tick poll không có request = **0 query** (có test).

**Kiểm thử:** `tests/unit/modules/conversation/application/canvasContext.test.ts` (7). Toàn bộ suite **1118/1118**.

---

# Thay đổi: Context v2 — đợt coding C0–C6 (Code Workspace, tool agentic, Debug Journal) (29/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-22112026-context-engineering-v2/07-coding-workspace-agentic-flow` + `planning/planning-22112026-context-engineering-v2/06-implementation-plan` · Làm **trước** điều kiện "P5 chạy ổn trên dev" theo yêu cầu người dùng (29/11) · Q5–Q9 theo mặc định đề xuất · Handoff: `planning/planning-22112026-context-engineering-v2/handoff/01-prod-rollout`

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **C1 — store**: migration **011** (`conversations.workspace` JSONB, `workspace_rev`), `ArtifactKind.CODE_FILE` (mỗi version 1 row: `{path, language, code, baseVersion, origin}`), `MessageKind.WORKSPACE`; `TurnWrite.workspace` ghi **trong cùng transaction** của turn (`WHERE workspace_rev = expected`); `load` thêm 1 nhánh UNION lấy **bản hiện hành** của mọi file workspace (vẫn 1 query) | Q6: `data_json` + trần `CODE_FILE_MAX_CHARS`, tách 011. Q8: theo conversation |
| 2 | **Domain** `context/domain/codeWorkspace.ts` (thuần): `applyPatch` (SEARCH/REPLACE khớp **đúng 1 lần**, I2), `commitWorkspace` (patch chỉ trên version hiện hành, 1 version mới/path/turn, dedupe theo hash, giới hạn file/kích thước, kiểm ngoặc — Q7 bước 1), `renderWorkspace` (bậc nguyên văn → outline → index + dòng `⚠ Đã rút gọn`, I5), `selectFocus` (tất định), Debug Journal append-only (I6: report của người dùng quyết định attempt `failed`/`partial`/`fixed`; patch khi có bug mở mà không ghi attempt ⇒ tự tạo attempt pending), Task Plan | fast-check: patch áp được ⇔ khớp 1 lần |
| 3 | **Intake** `context/domain/codeIntake.ts`: code block `path=`/`base=vN`/SEARCH-REPLACE, chữ ký lỗi (`codeErrorSignatures.constants.ts`: Invalid hook call, Too many re-renders, provider, key, hydration, import, TS…), `package.json` ⇒ op ledger `code.framework=react@18.3.1` (tất định, có evidence), "chạy được rồi" ⇒ fixed, intent `code_guide` bằng rule, lệnh `/state /file /forget /bug`, `withCodeRefs` cho compaction (I1: code ⇒ `⟦file path vN⟧`) | Intent đặt ở **context** (không ở `routing` như 05 ghi): `routing` đã import `context`, đặt ngược sẽ vòng phụ thuộc |
| 4 | **C2 — prompt** lớp **⑤''** sau ⑤' (tail, ngoài prefix cache): `skill.code.guide` (+ `skill.code.debug` khi có bug mở, `skill.code.review` khi xin review, `domain.react` khi stack React) + `## WORKSPACE (rev N, cập nhật Tn)` | 4 file mới trong `prompts/` (không static) — `promptVersion` **không đổi** (`68c8fcc0e616`) |
| 5 | **C3/I4**: lượt mới của cùng conversation chờ job nền (ledger) tối đa `CODE_STATE_WAIT_MS`; quá hạn ⇒ dòng `(state đến Tk … chưa xử lý xong)` + manifest `stillRunning`, `waitedMs` | File code commit đồng bộ nên không bao giờ trễ (I3) |
| 6 | **C4 — agent**: tool `list_files`, `read_file`, `search_workspace`, `propose_patch`, `record_attempt`, `update_plan` (`context/infrastructure/agentTools/codeTools.ts`, `ToolBudgetGroup.CODE`, budget `AGENT_MAX_CODE_TOOL_CALLS`); `CodeWorkspaceSession` **stage** thay đổi, kiểm patch ngay để model đọc lỗi và thử lại; commit trong `finish` | `AgentRunner` đếm budget theo nhóm; `AGENT_MIN_TOOL_CALLS` tính cả lần gọi tool code. Mức gợi ý < L3 (`code.hint_level`) ⇒ không có `propose_patch` |
| 7 | **Single-shot fallback**: khối ```` ```lang path=… base=vN ```` (cả file hoặc SEARCH/REPLACE) trong câu trả lời được parse và commit như tool; sai base / khớp ≠ 1 / vỡ ngoặc ⇒ **từ chối**, ghi `manifest.workspace.rejected` + log `warn` | Không bao giờ có version hỏng |
| 8 | **API**: response/`done` thêm `workspaceRev`, `codeFiles[{path, version}]`, `hintLevel`; lệnh `/state`, `/file <path>`, `/forget <path>`, `/bug close <id>` trả lời **không gọi model** (`PreparedChatTurn.directAnswer`), ghi turn kind `workspace` (ngoài history + ledger) | `/forget`, `/bug close` tăng `workspace_rev` |
| 9 | **Manifest** thêm `intent`, `workspace {rev, focus, outline, omitted, committed, rejected}`, `stillRunning`; log `[context] code_guide full T6 rev=2 focus=1 outline=0 omitted=0 …`; replay dựng lại turn coding (ghi chú khi workspace đã đổi rev) | |
| 10 | `LEDGER_SYSTEM` thêm key `code.*` + quy đổi mức gợi ý L0–L3 | |
| 11 | **C0 — eval**: offline `tests/unit/modules/context/codeWorkspaceFlow.test.ts` (E1–E9 + lệnh + replay, `AgentRunner` thật + model kịch bản trên PGlite); live `evals/golden/coding.jsonl` qua `npm run eval:ordering -- --set coding` (thêm `must_exclude`) | Live **chưa chạy** (không có harness dev) |

**Biến môi trường mới** (đều có mặc định, không secret; in trong `GET /api/config`):

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `CODE_WORKSPACE_ENABLED` | `true` | `false` ⇒ không intent coding, không workspace, không tool code (rollback); lệnh `/state`… đi như câu hỏi thường |
| `CODE_WORKSPACE_MAX_FILES` | `40` | Số path tối đa |
| `CODE_FILE_MAX_CHARS` | `60000` | Trần một file (lớn hơn ⇒ từ chối, có lý do) |
| `CODE_FOCUS_MAX_CHARS` | `24000` | Tổng nguyên văn file focus trong prompt (outline dùng thêm ≤ 25%) |
| `CODE_STATE_WAIT_MS` | `1500` | Chờ job nền trước khi dựng turn (I4) |
| `CODE_DEBUG_RENDER_ATTEMPTS` | `10` | Attempt mới nhất render mỗi bug mở |
| `CODE_DEBUG_MAX_FAILED` | `3` | Số lần ❌ trước khi bảo model hỏi thêm thông tin |
| `AGENT_MAX_CODE_TOOL_CALLS` | `8` | Budget tool nhóm CODE (tách khỏi `AGENT_MAX_TOOL_CALLS`) |

**Kiểm thử:** thêm `codeWorkspace.test.ts` (12, có fast-check), `codeIntake.test.ts` (5), `codeWorkspaceFlow.test.ts` (12, E2E), 1 test budget CODE trong `agentRunner.service.test.ts`. Toàn bộ suite **1111/1111**; `tsc`, `npm run build`, `prompts:check` sạch.

---

# Thay đổi: Context Engineering v2 — 2 mode `full`/`reply`, `[Tn]`, Fact Ledger, Context Manifest (29/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-22112026-context-engineering-v2` (P0–P5; đợt coding C0–C6 chưa làm) · Handoff prod: `planning/planning-22112026-context-engineering-v2/handoff/01-prod-rollout.md`

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **P1 — nhãn turn**: mọi message trong history mang `[Tn] ` (Tn = ⌈seq/2⌉), summary mở đầu bằng `[T1–Tk]`, khối ⑤' kết thúc bằng `[Tn] = câu hỏi hiện tại`. `prompts/policies/conversation.md` **1.1.0** thêm mục `ORDER AND CHANGES` ("turn sau thắng turn trước") | Câu hỏi (`textContent`) **không** bị sửa (orchestrator tách câu theo nó). `system-prompt.md` tạo lại → test `promptSources` hết đỏ (đỏ sẵn trên `main`) |
| 2 | **P2 — Fact Ledger** (`context/domain/factLedger.ts`): fact append-only `F1…` có `turn`, `kind`, `source`, `status` (`active`/`superseded`/`retracted`), `supersededBy`. Aux model (prompt `LEDGER_SYSTEM`) chỉ **đề xuất** `ADD/SUPERSEDE/RETRACT/NOOP`; domain áp tất định + kiểm từng op (target tồn tại & active; assistant chỉ tạo `proposal`, không sửa fact của user; hypothesis không thay decision) | Job nền `ContextJobs.updateLedger` sau mỗi turn (cả `/c4`), khoá theo conversation, đọc từ `ledger_upto_seq`, ghi optimistic. Lỗi/JSON hỏng ⇒ chỉ thiếu ledger, câu trả lời không ảnh hưởng |
| 3 | Khối ⑤' `## CONVERSATION STATE (mới nhất thắng)` — `### Hiện hành` / `### Đã thay đổi` — đặt ở tail **sau registry, trước JIT** (cả layout V1 lẫn V2; không bao giờ ở system prompt ⇒ prefix ① không đổi) | `layoutConversationMemory` nhận layer `state` |
| 4 | Compaction: `SUMMARY_SYSTEM` thêm mục **🔄 Đã thay đổi** + ghi `(Tn)`; input thêm `LEDGER (authoritative)`; transcript dùng nhãn `[Tn]`; hậu kiểm `ensureLedgerConsistency` (summary còn nhắc lựa chọn cũ mà thiếu dòng 🔄 ⇒ tự thêm, không gọi LLM lần 2) | `compactIfNeeded(..., ledger?)` — tham số mới optional, luồng C4 giữ nguyên |
| 5 | **P2.5 — Context Manifest**: mỗi câu trả lời lưu `messages.context_manifest` (mode, layout, turn, `promptHash`, `prefixHash`, layer + token ước lượng + id fact/artifact, `ledger.uptoSeq`, `staleState`, reply chain) + 1 log `[context] full T6 hist=8 ledger=3/1 upto=10 tokens≈2.1k prompt=… (conv …)` | Không lưu text prompt. Ghi cùng transaction của turn (không thêm query) |
| 6 | `ContextReplayService` + `npm run replay:context -- <conversationId> <messageId> [--prompt]`: dựng lại prompt từ DB (ledger "as of" `uptoSeq` — chính xác nhờ append-only) và so `promptHash` | Chỉ đọc (2 SELECT). Chỉ trỏ Neon **dev** |
| 7 | **P3 — API** `POST /api/chat`: body `contextMode` (`full` mặc định \| `reply`), `replyToMessageId` (UUID; bắt buộc với `reply`, cần `conversationId`). Response/`done` thêm `userMessageId` | `reply` ⇒ history = chuỗi tổ tiên (`domain/replyChain.ts`: cặp user+assistant mỗi turn, chống vòng, ≤ `CONTEXT_REPLY_MAX_DEPTH`), không summary; ledger của **cả** conversation (Q2). Tin ngoài cửa sổ snapshot ⇒ `loadMessagesByIds` (1 query, chỉ mode reply). Tin của conversation khác ⇒ **400**, không rò dữ liệu. Client cũ không gửi gì ⇒ y như trước |
| 8 | `conversation-store`: migration **010** (`messages.reply_to_message_id`, `context_mode`, `context_manifest`; `conversations.ledger`, `ledger_upto_seq`), port `saveLedger` (optimistic) + `loadMessagesByIds`; `GET /api/conversations/:id` message thêm `replyToMessageId`, `contextMode`, `contextManifest` | INSERT tự bỏ `reply_to` trỏ sang conversation khác (phòng thủ 2 lớp). `ContextMode` đặt ở `conversation-store` (thuộc tính lưu của message; context import từ đó — tránh phụ thuộc vòng) |
| 9 | **P0/P5 — eval**: `evals/golden/context-ordering.jsonl` (15 case, 11 nhóm theo 04 §7) · nửa offline `tests/unit/modules/context/contextOrdering.golden.test.ts` (chạy trong `npm test`) · nửa live `npm run eval:ordering [-- --label baseline]` (cần harness dev) | Live **chưa chạy** (không có harness dev đang chạy) — xem handoff |
| 10 | Dọn theo rules trong vùng sửa: `JitSection/JitAmbiguity/JitSelection` (từ `contextAssembler.ts`), `StoredRow` (turn service), `MemoryConversation` (in-memory store) chuyển vào `interfaces/` | Không đổi hành vi |

**Biến môi trường mới** (đều có mặc định, không secret; in trong `GET /api/config`):

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `CONTEXT_LEDGER_ENABLED` | `true` | `false` ⇒ không job, không render fact (rollback) |
| `CONTEXT_LEDGER_TRIGGER` | `always` | `cue` = chỉ gọi aux khi có từ khoá thay đổi (`dùng`, `không`, `đổi`, `actually`…) |
| `CONTEXT_LEDGER_MAX_FACTS` | `120` | Vượt ⇒ fact không còn hiệu lực cũ nhất thành dòng archive; fact active không bao giờ bị cắt |
| `CONTEXT_LEDGER_RENDER_ACTIVE` | `40` | Dòng "Hiện hành" tối đa trong prompt |
| `CONTEXT_LEDGER_RENDER_CHANGED` | `15` | Dòng "Đã thay đổi" tối đa |
| `AUX_LEDGER_TIMEOUT_MS` | `60000` | Timeout lời gọi aux của ledger (bằng compaction) |
| `CONTEXT_REPLY_ENABLED` | `true` | `false` ⇒ `reply` được trả lời như `full` (liên kết vẫn lưu) |
| `CONTEXT_REPLY_MAX_DEPTH` | `8` | Số turn tối đa của chuỗi reply |
| `CONTEXT_MANIFEST_ENABLED` | `true` | Ghi manifest + log `[context]` |

**Chi phí:** +1 lời gọi aux (model phụ) mỗi turn có chữ của user (`always`) và +1 câu `UPDATE conversations SET ledger…` **chạy nền ngay sau turn khi Neon còn thức** (không thêm lần đánh thức; test budget: 3 round-trip với ledger bật, 2 khi tắt). Mode `reply` có thể thêm 1 SELECT khi tổ tiên đã ra ngoài cửa sổ.

**Kiểm thử:** 9 file test mới (Fact Ledger + fast-check, reply chain, manifest, assembler v2, E2E trên PGlite, store contract v2 cho cả 2 store, mapper, config, golden ordering). Toàn bộ suite **1081/1081** (trước: 1012/1013); `tsc` + `npm run build` + `npm run prompts:check` sạch. Fast-check tìm ra 1 lỗi thật (op có statement toàn khoảng trắng lọt qua `applyLedgerOps`) — đã sửa.

---

# Thay đổi: nút chụp từ client qua hàng đợi trigger (28/11/2026 — prototype)

> Trạng thái: **chưa commit** · Luồng: `cter-capture-client` (nút) → `POST /api/captures/trigger` → `cter-ldb-capture` poll `GET /api/captures/trigger/pending` → chụp + upload → client đọc `/api/captures/view`. `Ctrl+M` vẫn là fallback.

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `src/modules/capture/application/captureTriggerQueue.ts` | Hàng đợi RAM 1 lệnh: TTL mặc định 30 s, tối đa 1 lệnh / 3 s, `consume()` nguyên tử để không chụp trùng. Mất lệnh khi Render restart → client bấm lại |
| 2 | `POST /api/captures/trigger` | Public (không key). `202` lệnh mới / `200` nếu còn lệnh đang chờ / `429` + `Retry-After` khi bấm liên tục. Folder/index **do server pin**, mọi giá trị client gửi bị bỏ qua |
| 3 | `GET /api/captures/trigger/pending` | Tool poll; trả `{ pending: false }` hoặc `{ pending: true, command }` kèm `Cache-Control: no-store`. GET là consume |
| 4 | `CAPTURE_TRIGGER_ENABLED`, `CAPTURE_TRIGGER_FOLDER`, `CAPTURE_TRIGGER_BATCH_INDEX`, `CAPTURE_TRIGGER_TTL_SECONDS`, `CAPTURE_TRIGGER_MIN_INTERVAL_MS` | Mặc định **tắt** → cả 2 route trả 503. Cần `CAPTURE_API_KEY` (upload phải bật). `1`/`true` đều được nhận |
| 5 | `.env.example`, `render.yaml` | Thêm biến mới; `CAPTURE_PUBLIC_VIEW_FOLDER=ldb` giữ nguyên. Không đưa secret vào bundle Vite của client |

**Kiểm thử:** `tests/unit/modules/capture/capture.routes.test.ts` thêm 5 test (opt-in/503, consume 1 lần, pin folder/index, rate limit, TTL) + mở rộng test 503.

---

# Thay đổi: public view ảnh LDB cho cter-capture-client (28/11/2026 — prototype)

> Trạng thái: **chưa commit** · Luồng: `cter-ldb-capture` (Ctrl+M) → upload `/api/captures` → `cter-capture-client` đọc ảnh

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `GET /api/captures/view` | **Không cần key**. Trả `{ folder, batches }` của đúng 1 folder do `CAPTURE_PUBLIC_VIEW_FOLDER` chỉ định. Giới hạn `limit` 1–100 (mặc định 20) |
| 2 | `GET /api/captures/view/{index}/{name}` | **Không cần key**. Trả bytes ảnh + `Cache-Control: public, max-age=600`. Folder được suy từ cấu hình, không nhận từ URL → không đọc được folder khác |
| 3 | `CAPTURE_PUBLIC_VIEW_FOLDER` (mới) | Trống = 2 route trên trả 503 (fail-closed). Giá trị được normalize như folder capture. `CAPTURE_API_KEY` vẫn là công tắc bật toàn module |
| 4 | `.env.example`, `render.yaml` | Thêm biến mới; Render đặt sẵn `ldb`. Không đưa `CAPTURE_API_KEY` vào bundle Vite của client |

**Kiểm thử:** `tests/unit/modules/capture/capture.routes.test.ts` thêm 1 test (public view key-free/giới hạn folder/fail-closed) + mở rộng test 503.

---

# Thay đổi: đẩy ảnh Capture mới sang Starlinguide (15/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-starlinguide-push`) · Plan: `planning/planning-15112026-starlinguide-push`

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | Port `CaptureImageSink` trong module `capture`: `addImage` báo `imageStored` **sau** khi lưu R2; xoá ảnh/bài báo `imageDeleted` | Nạp index từ R2 lúc khởi động không báo gì → ảnh đã có trong bucket không bao giờ tự đẩy. Lỗi listener bị nuốt, upload vẫn `201` |
| 2 | Module mới `src/modules/starlinguide` (domain / application / infrastructure / presentation) | Hàng đợi RAM (metadata, ≤ 200 ảnh), debounce `STARLINGUIDE_FLUSH_DELAY_MS`, ≤ 20 file / 28 MB mỗi request, 1 request cùng lúc. Bytes đọc từ storage ngay trước khi gửi |
| 3 | Retry theo tài liệu đối tác | Cặp `INTERNAL_SERVER_ERROR` gửi lại riêng (10 s/60 s/300 s); 429 theo `Retry-After`; 5xx/mạng gửi lại cả request ≤ 3 lần; timeout ≤ 1 lần; 413 chia đôi; 401 dừng hẳn tới khi sửa env + restart |
| 4 | `GET /api/captures/starlinguide/status`, `POST /api/captures/batches/{folder}/{index}/starlinguide` | Cần `X-Capture-Key` (`CAPTURE_API_KEY`) hoặc `ADMIN_TOKEN`. Email luôn bị che (`a***@x.com`). Re-push có thể tạo bản trùng |
| 5 | SIGTERM: gửi nốt ảnh đang chờ trong 8 s | Còn sót thì log để re-push |
| 6 | `GET /api/config`: `STARLINGUIDE_ENABLED`, `STARLINGUIDE_HOST`, `STARLINGUIDE_EMAIL_COUNT`, `STARLINGUIDE_FLUSH_DELAY_MS`, `STARLINGUIDE_TIMEOUT_MS` | Không lộ secret, không lộ email |

**Biến môi trường mới** (`.env.example`, `render.yaml` `sync: false`):

| Biến | Bắt buộc | Mặc định |
|---|---|---|
| `STARLINGUIDE_API_BASE_URL` | Công tắc (trống = tắt) | — |
| `STARLINGUIDE_PARTNER_SECRET` | Có khi bật (**secret**) | — |
| `STARLINGUIDE_EMAILS` | Có khi bật (1–20, đúng hoa/thường) | — |
| `STARLINGUIDE_FLUSH_DELAY_MS` | Không | `5000` (1000–60000) |
| `STARLINGUIDE_TIMEOUT_MS` | Không | `120000` (10000–600000) |

**Kiểm thử:** `tests/unit/modules/starlinguide/*` 5 file, 33 test; full suite 1007/1008 (1 fail có sẵn `promptSources` / `system-prompt.md`, cũng fail trên `main`); `tsc --noEmit` + `npm run build` sạch.

---

# Thay đổi: `GET /api/chat/status` trả `limits.maxImages` (14/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-14112026/05-capture-image-selection` (giai đoạn 1, #5)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `GET /api/chat/status` thêm `limits: { maxImages }` (= `MAX_CHAT_IMAGES`) | Cloak đọc giới hạn ảnh bằng chat token. `GET /api/config` cần `ADMIN_TOKEN` nên client không dùng được. Field mới, client cũ bỏ qua |

**Biến môi trường:** không có biến mới. Không đổi giá trị nào.

**Kiểm thử:** `tests/unit/modules/chat/presentation/chat.routes.test.ts` thêm 1 test (30/30); `tsc --noEmit` sạch.

---

# Thay đổi: `/api/c4` theo `MAX_CHAT_IMAGES`; chuẩn bị nới giới hạn ảnh lên 20 (14/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-14112026/05-capture-image-selection` (giai đoạn 2)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `/api/c4` đọc `MAX_CHAT_IMAGES` thay vì hằng `DEFAULT_MAX_CHAT_IMAGES` (10) | Trước đây đổi env chỉ có tác dụng với `/api/chat`; `/api/c4` vẫn chặn ở 10 cả `images` lẫn `imageIds`. `C4ModuleConfig.maxImages` ← `config.chat.maxImages` (`main.ts`), `C4Controller`, `toC4SketchRequest(body, maxImages)` |
| 2 | `.env.example`, `docs/DEPLOYMENT-GUIDE.md`: ghi giá trị khuyến nghị `MAX_CHAT_IMAGES=20`, `CONTEXT_MAX_PROMPT_IMAGES=24` | Mặc định trong code **không đổi** (10 / 16) |

**Biến môi trường:** không có biến mới. Đổi giá trị hai biến đã có, **dev trước**: `MAX_CHAT_IMAGES` 10 → 20, `CONTEXT_MAX_PROMPT_IMAGES` 16 → 24. Prod theo handoff `planning/planning-14112026/handoff/04-image-limit-20-runbook`, không tự đổi. `render.yaml` giữ 10 tới khi đo TTFT xong.

**Kiểm thử:** `tests/unit/modules/c4/presentation/c4ImageLimit.test.ts` (2 test); `tsc --noEmit` sạch.

---

# Thay đổi: CORS cache preflight `Access-Control-Max-Age: 600` (14/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-14112026/04-capture-camera-upload-slow`

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `applyCors` thêm `Access-Control-Max-Age: 600` (hằng `CORS_MAX_AGE_SECONDS`) | Trước đây không có, Safari chỉ nhớ preflight khoảng 5 s nên ảnh chụp từ `cter-capture-client` lên lẻ tẻ thì mỗi ảnh tốn thêm một `OPTIONS` tới Render. Áp dụng mọi route; WebKit giới hạn 600 s |

**Biến môi trường:** không có biến mới. Không đổi API. Hệ quả: đổi `ALLOWED_HEADERS`/`ALLOWED_METHODS` sau này thì trình duyệt cần tối đa 10 phút mới thấy.

**Kiểm thử:** `tests/unit/shared/http/cors.test.ts` (2 test) pass; `tsc --noEmit` sạch.

---

# Thay đổi: Lưu ý bắt buộc khi làm bài kiến trúc — N-Tier đủ 4 layer, microservice có Discovery Service (14/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-12112026-wave3`) · Plan: `planning/planning-14112026/02-architecture-mandatory-checks`

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `prompts/domains/system-architecture.md` 1.5.0 → **1.6.0** | Khối `<mandatory_checks>`: **L1** mọi component diagram của backend service/module (và mọi design N-Tier) có đủ Controller, Service, Domain Model, Repository; **L2** mọi design microservice có `Discovery Service` (service register, gateway resolve). Modular monolith không cần. Review/sửa/giải thích design có sẵn cũng phải báo thiếu. `<connectivity>` thêm liên kết layer và discovery |
| 2 | `skills/c4/level-component.md` 1.3.0, `level-container.md` 1.4.0, `critic-design.md` 1.1.0 (check 8, 9), `review.md` 1.2.0 (hàng "Mandatory checks") | TS fallback trong `c4Prompts.constants.ts` sửa giống hệt (parity test) |
| 3 | Validator: **C10 `MISSING_LAYER`** (component level) và **C11 `MISSING_DISCOVERY`** (container level), cả hai là **warning** → vào critic, không vào repair | `diagramConnectivity.ts`, `connectivity.constants.ts`. Lint PlantUML trong chat không đổi (chỉ C1, C2, C7) |
| 4 | Golden R15 (N-Tier layers), R16 (container có Discovery Service), R17 (review design thiếu discovery) | `evals/golden/rule-compliance.jsonl`; chưa chạy live |
| 5 | `system-prompt.md` sinh lại | `promptVersion 0abfdce5e872` |

**Biến môi trường:** không có biến mới. Không đổi API.

**Kiểm thử:** `npm run prompts:check` sync; `tsc --noEmit` sạch; `vitest run` 970/970 (thêm test C10, C11; fixture microservice có Discovery Service). `eval:rules` R15–R17 chưa chạy (cần harness dev).

---

# Thay đổi: Photo capture — xoá từng ảnh bằng `deleteToken` (14/11/2026, chiều)

> Trạng thái: **chưa commit** · Lý do: web app `cter-capture-client` thêm nút **Xoá** ảnh đã tick (góp ý người dùng 14/11).

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | Mới: `DELETE /api/captures/batches/{folder}/{index}/images/{name}` → `{ ok: true }` | Cho phép với `CAPTURE_API_KEY`/`ADMIN_TOKEN`, **hoặc** `deleteToken` của chính ảnh (`?token=` / `X-Delete-Token`). Sai/thiếu → 403. Ảnh không có → 404 |
| 2 | Response upload ảnh thêm `deleteToken` | HMAC-SHA256(`CAPTURE_API_KEY`, `capture-image-delete:{folder}/{index}/{name}`), 16 byte base64url. Không lưu state; đổi `CAPTURE_API_KEY` = mọi token cũ hết hiệu lực |
| 3 | `CaptureCatalog.removeImage` + `CaptureService.deleteImage` | Xoá object R2/local + bump `Batch.updatedAt` để người nhận dùng `since` thấy thay đổi |

**Biến môi trường:** không có biến mới. CORS không đổi (`DELETE` đã có trong `ALLOWED_METHODS`; client gửi token qua query).

**Kiểm thử:** `tests/unit/modules/capture` 13/13 (thêm ca token đúng / sai / token của ảnh khác / 404 lần hai / key đọc xoá được), `tsc --noEmit` sạch.

---

# Thay đổi: Photo capture — upload không cần key, `CAPTURE_API_KEY` chỉ để đọc (14/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-12112026-wave3`) · Plan: `planning/planning-13112026-photo-capture/04-plan-public-upload`
> · Client: `cter-capture-client` bỏ ô Capture key (chỉ còn tên người chụp, bài gần đây lưu trên máy). Cloak client và monitoring không đổi.

## Vì sao

Bản 13/11 bắt người chụp nhập key. Yêu cầu đúng: ai mở web app cũng upload được; key chỉ dành cho backend bên nhận để đọc.

## Thay đổi

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `POST /api/captures/batches` và `POST /api/captures/batches/{folder}/{index}/images` **không kiểm tra key** | Vẫn giữ: 15 MB/ảnh, 60 ảnh/bài, magic bytes, `CAPTURE_FOLDER_PATTERN`, CORS theo `FRONTEND_URL` |
| 2 | `GET` (list, folders, batch, files) và `DELETE` batch: chỉ nhận `CAPTURE_API_KEY` hoặc `ADMIN_TOKEN` | Trước: `DELETE` đi theo quyền upload |
| 3 | `CAPTURE_API_KEY` vẫn là công tắc bật: trống = **mọi** route 503, cả upload | |
| 4 | Bỏ biến `CAPTURE_UPLOAD_KEY`, enum `CaptureAccess`, dòng `/api/config` `CAPTURE_SEPARATE_UPLOAD_ACCESS` | |

## Biến môi trường

| Biến | Thay đổi |
|---|---|
| `CAPTURE_UPLOAD_KEY` | **Bỏ**. Xoá trên Render nếu đã đặt (đặt cũng không còn tác dụng) |
| `CAPTURE_API_KEY` | Không đổi tên/giá trị; nay chỉ là key đọc/xoá + công tắc bật. Không nhập vào web app |

## Rủi ro chấp nhận

Ai biết URL harness đều upload được (spam, tốn dung lượng R2). Giảm thiểu: giới hạn kích thước/số ảnh, magic bytes, lifecycle R2, CORS. Không làm rate limit theo IP (plan 04 §6 O1).

## Kiểm thử

- `tests/unit/modules/capture/capture.routes.test.ts`: upload không key → 201; `GET`/`DELETE` không key hoặc sai key → 401; `ADMIN_TOKEN` đọc được; thiếu `CAPTURE_API_KEY` → 503 cho cả upload, đọc, xoá.

---

# Thay đổi: Trả lời đủ dài, đủ câu, đủ mọi câu hỏi trong một lượt — answer plan, sinh theo phần, auto-continue, kiểm tra phủ (13/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-12112026-wave3`) · Plan: `planning/planning-12112026/08-long-complete-answers` (Bước 1–5, 7 phía harness, 8)
> · Client: `cter-interview-cloak-client` (hiện "Phần i/n", "đang viết tiếp…", cảnh báo `coverage.missing`) và `cter-monitoring-client-ui` (khối `answers`) làm riêng. Tương thích ngược: sự kiện NDJSON mới chỉ thêm `type` mới; `ANSWER_COMPLETENESS_ENABLED=false` trả về hành vi cũ.

## Vì sao

Câu trả lời tự luận ngắn, câu văn cụt; prompt nhiều câu hỏi bị cắt giữa chừng, người dùng phải nhắn "làm tiếp". Nguyên nhân đã xác minh: rule ép ngắn trong `prompts/`, trần output thấp (Claude 4096 cứng), không đọc `finish_reason`, không tách câu hỏi, deadline 90 s.

## Thay đổi

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `prompts/`: policy mới `policies/answer-completeness.md` (order 15, static); `core/system.md` 2.2.0 (bỏ "Keep it concise"); `policies/language.md` 1.1.0 (trả lời **cùng ngôn ngữ với câu hỏi**, bỏ "every sentence should earn its place"); `skills/essay/writer.md` 1.2.0; skill mới `skills/answer/{plan,section,continue,coverage-fix}.md`, `skills/essay/verb-expectations.md` (chuyển từ `essay.constants.ts`); `skills/routing/essay-analysis.md` 1.1.0 (1–12 ý) | `system-prompt.md` sinh lại (promptVersion đổi → KV cache prefix đổi 1 lần). `domains/system-architecture.md` do plan 04 sửa |
| 2 | Mọi adapter trả `finishReason` (`stop` / `length` / `safety` / `other`): Gemini `MAX_TOKENS`, OpenAI `length` + Responses `response.incomplete`, Claude `max_tokens`, OpenRouter/Grok `length` | `AIAnswer.finishReason` |
| 3 | Trần output đồng nhất: Claude dùng `AI_MAX_OUTPUT_TOKENS` (bỏ 4096 cứng), Grok gửi `max_tokens`, agent OpenAI Responses gửi `max_output_tokens`, OpenRouter mặc định theo `AI_MAX_OUTPUT_TOKENS` khi không đặt `OPENROUTER_MAX_TOKENS`; `MODEL_OUTPUT_LIMITS` kẹp theo model | Chỉ có giới hạn xác minh từ SDK (Claude Opus 4/4.1 non-streaming 8192); các model khác **chưa xác minh** → gửi đúng giá trị cấu hình |
| 4 | Gemini: thinking ăn chung trần → nếu phần còn lại < 4096 token thì hạ mức thinking một bậc (log) | `fitThinkingLevel` |
| 5 | `AnswerOrchestrator` (module chat) bọc chat single-shot + agent, trả lời hội thoại Canvas và file Q&A: tách câu hỏi bằng luật (0 lần gọi model) → khối `<answer_plan>` sau câu hỏi (lớp ⑦, không đụng prefix tĩnh) → sinh theo phần (≤ 3 câu/phần khi vượt ~6144 token/lần gọi) nối liền trong cùng stream → auto-continue khi `finishReason=length` hoặc lỗi sau khi đã stream chữ → kiểm tra phủ (nhãn "Câu i" + ≥ 60 % số từ) → 1 lần bổ sung phần thiếu | Lưu **một** tin assistant đã ghép, không thêm query Neon. `/c4` và Essay Mode không đi qua orchestrator |
| 6 | NDJSON `/api/chat` thêm sự kiện: `answer_plan {total, questions:[{id,label}]}`, `section {index,total}` (1-based), `continuation {n}`, `coverage {missing:[ids]}` (mảng rỗng = đủ). DTO thêm `completeness` | Chữ vẫn đi bằng `delta`; client cũ phải bỏ qua `type` lạ (chưa xác minh trên client) |
| 7 | Essay Mode: `ESSAY_MAX_ASPECTS` (mặc định 12, trước cố định 6); đọc **mọi** "(N điểm)" → `target_words` từng câu; bỏ kẹp 8192 (dùng `AI_MAX_OUTPUT_TOKENS`); `<essay>` không đóng hoặc bị cắt → viết tiếp (≤ `ANSWER_MAX_CONTINUATIONS`) | |
| 8 | Lịch sử: lượt assistant **gần nhất** giữ tới `HISTORY_ASSISTANT_TURN_MAX_CHARS` ký tự (các lượt cũ 6000) | "làm tiếp" thấy đủ câu trả lời dài trước |
| 9 | `GET /api/metrics/latency` thêm khối `answers: {turns, questionsPerTurnAvg, sectionsTotal, continuationsTotal, truncatedRemaining, completeRate, outputTokensAvg, longTurnP95Ms}` | RAM, 0 query DB, tính từ lúc khởi động |
| 10 | `/api/config` thêm `AI_MAX_OUTPUT_TOKENS`, `ANSWER_*`, `LONG_ANSWER_DEADLINE_MS`, `ESSAY_MAX_ASPECTS`, `HISTORY_ASSISTANT_TURN_MAX_CHARS` | |
| 11 | Eval: `evals/golden/multi-question.jsonl` (8 case: 3/5/8/12 câu, có/không điểm, trộn tự luận + tính + vẽ, a/b/c, 1 câu ngắn); `npm run eval:answers` (coverage, ≥ 80 % số từ, truncated, câu cụt, `--judge` 0–10; `--offline` chỉ kiểm bộ tách câu) | Live chỉ chạy vài case nhỏ trên dev |

## Biến môi trường

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `AI_MAX_OUTPUT_TOKENS` (đổi default) | 8192 → `16384` | Nay áp cho cả Claude, Grok, agent; OpenRouter dùng khi không đặt `OPENROUTER_MAX_TOKENS` |
| `ANSWER_COMPLETENESS_ENABLED` | `true` | `false` = rollback toàn bộ orchestrator |
| `ANSWER_MIN_WORDS_PER_QUESTION` | `300` | Câu tự luận không ghi điểm; có điểm = điểm × `ESSAY_WORDS_PER_POINT` (175); câu ngắn/tính/vẽ không ép |
| `ANSWER_SECTION_MAX_QUESTIONS` | `3` | |
| `ANSWER_MAX_CONTINUATIONS` | `2` | Mỗi phần; cũng dùng cho Essay |
| `ANSWER_COVERAGE_FIX` | `true` | |
| `LONG_ANSWER_DEADLINE_MS` | `240000` | Cả lượt nhiều phần; mỗi lần gọi thêm vẫn có `CHAT_DEADLINE_MS` riêng |
| `ESSAY_MAX_ASPECTS` | `12` | |
| `HISTORY_ASSISTANT_TURN_MAX_CHARS` | `12000` | |

Không có secret mới. `ESSAY_MODE_ENABLED` giữ `false` (bật sau khi `eval:answers` đạt).

## Rollback

`ANSWER_COMPLETENESS_ENABLED=false` (orchestrator chuyển thẳng request), `AI_MAX_OUTPUT_TOKENS=8192`, `ANSWER_MAX_CONTINUATIONS=0`. Không có migration.

## Kiểm thử

- Offline (provider giả): `tests/unit/modules/chat/answerOrchestrator.test.ts` (17), `answerEval.test.ts` (2), `tests/unit/shared/text/questionSplit.test.ts` (5), `tests/unit/modules/essay/essayCompleteness.test.ts` (4), `tests/unit/modules/ai/infrastructure/finishReason.test.ts` (4); cập nhật test history/OpenAI/OpenRouter/promptSources theo default mới.
- `npm run eval:answers -- --offline`: 8/8 case tách đúng số câu.
- **Chưa** chạy live (model thật, Neon dev); giới hạn output thật từng model chưa xác minh; client chưa kiểm với sự kiện mới.

---

# Thay đổi: Tiêu chí bàn luận design T1–T7, kiểm tra kết nối khối (B1), instances, multi-tenancy (13/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-12112026-wave3`) · Plan: `planning/planning-12112026/04-design-discussion-rules.md` (§3, §4, §5.1–5.4, §7, §8) + `05-multi-tenancy-knowledge.md` (khối `<multi_tenancy>`). Bỏ §5.5 (level Deployment, P2).
> · Client: `cter-interview-cloak-client` (bubble bàn luận, `noDiscussion`), `cter-monitoring-client-ui` (card Design compliance, counter orphan). Tương thích ngược: chỉ **thêm** event/trường.

## Thay đổi

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `prompts/domains/system-architecture.md` **1.5.0**: khối `<design_discussion>` (7 mục T1–T7, mục không áp dụng giữ heading + 1 câu lý do; circuit breaker bàn như Kafka; Kafka/security/observability chỉ vẽ khi cần), `<connectivity>`, `<multi_tenancy>`; phân tích kiến trúc viết đoạn văn đủ câu, bullet chỉ để liệt kê thành phần (plan 08) | Đến mọi path: chat, agent, essay, `/c4` |
| 2 | Skill C4: `system` 2.1.0 (bỏ "SMALLEST… no decoration"), `level-container` 1.3.0, `universal-rules` 1.1.0, `spec-shape` 1.1.0, `extract` 1.1.0, `review` 1.1.0 (thêm hàng T1–T7 + Connectivity); **mới** `discussion-system`, `discussion`, `critic-design` 1.0.0 | TS fallback `c4Prompts.constants.ts` giữ y hệt (test parity) |
| 3 | Validator kết nối C1–C9 (`c4/domain/diagramConnectivity.ts`): `ORPHAN_ELEMENT`, `DISCONNECTED_GRAPH`, `DB_WITHOUT_OWNER`, `QUEUE_ONE_SIDED` = error → vòng repair; `SERVICE_WITHOUT_DB`, `SHARED_DB`, `GATEWAY_COVERAGE`, `COMPONENT_NO_OUTBOUND`, `MISSING_INSTANCES` = warning → critic | Khối bị prune (không `covers`, không quan hệ) giờ ghi warning thay vì lặng lẽ; khối có `covers` mà mồ côi → error. Còn lỗi sau repair → vẫn trả diagram + dòng trong `criticNotes` |
| 4 | Event `level` thêm `connectivity: {errors, warnings}` (`{code, message, elementIds}`) | |
| 5 | Spec element thêm `instances` (`"3"`, `"2..10"`, `"auto"`) và `scaling` (`fixed\|hpa\|serverless`); PlantUML: `API Service x 3` hoặc dòng `Instances: 2..10 (HPA)` trong mô tả | Định dạng sai → error validator |
| 6 | Bước **Discussion writer** sau critic, trước review: stream `discussion_delta {text}`, kết thúc `discussion_done {discussion: {markdown, artifactId?, alias?}}`; artifact mới `design_discussion`; `done.discussion` | Khung 7 heading do code ép (`discussionFrame.ts`): mục thiếu → "Chưa phân tích", không gọi lại model. Chạy cả khi `fast`; bỏ khi body `noDiscussion: true` |
| 7 | Brief: `tenancySignals`, `cloudScope` (`full-cloud\|hybrid\|on-prem\|unknown`), `scaleHints`; slot `tenancy`, `deployment_target` (impact thấp, chỉ hỏi khi có tín hiệu nhưng chưa rõ, vẫn ≤ 3 câu) | Brief cũ trong session không có trường mới vẫn đọc được |
| 8 | Chat/agent: guard PlantUML lint thêm C1/C2/C7 trên khối C4 (dùng chung lượt repair `DIAGRAM_SYNTAX_MAX_REPAIRS`); không sửa được → thêm 1 dòng cảnh báo dưới khối. Tool `validate_diagram` trả thêm dòng `CONNECTIVITY ERROR/WARNING` | |
| 9 | `GET /api/metrics/latency` → `diagramGuard` thêm `orphanFound`, `orphanRepaired`, `connectivityErrors` (chat + /c4, RAM, 0 query DB) | |
| 10 | Eval: R09–R14 trong `evals/golden/rule-compliance.jsonl` (R11 chấm bằng lint, `lint_connectivity`); `npm run eval:c4` (`scripts/eval-c4-design.ts`, 3 đề, `fast`, xoá conversation sau khi chạy) ghi `evals/results/<date>-design-<promptVersion>.json` kind `design-compliance`; `GET /api/evals?kind=` lọc theo kind | |

## Biến môi trường mới

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `C4_DESIGN_DISCUSSION_ENABLED` | `true` | Bật bước bàn luận thiết kế T1–T7 trên `/c4` (+1 call model/run). `false` = rollback |
| `DIAGRAM_CONNECTIVITY_CHECK` | `true` | Bật validator C1–C9 trên `/c4` và lint kết nối PlantUML trong chat/agent |

Không có secret mới. Không có migration (artifact kind là TEXT tự do).

# Thay đổi: Lazy history + đổi tên conversation — phân trang keyset, `PATCH /api/conversations/:id`, detail nhẹ (13/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-12112026-wave3`) · Plan: `planning/planning-12112026/07-lazy-history-and-rename.md` (Bước 1, 2, 3, test Bước 6)
> · Client: `cter-interview-cloak-client` (sidebar 3 mục + "Xem thêm" 20, rename inline), `cter-monitoring-client-ui` ("Tải thêm", Đổi tên). Tương thích ngược: chỉ **thêm** trường; client cũ không truyền `cursor`/`messages` vẫn chạy như trước.

## Vì sao

Sidebar chỉ cần 3 cuộc trò chuyện gần nhất, tải tiếp khi bấm "Xem thêm"; tin nhắn chỉ tải khi bấm vào; người dùng muốn đặt tên cho cuộc trò chuyện. Mỗi lời gọi vẫn 1 query Neon.

## Thay đổi

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | `GET /api/conversations?limit=&cursor=` trả thêm `nextCursor` (keyset `(updated_at, id) DESC`, lấy `limit+1` hàng, không `COUNT`) | Cursor = base64url của `updated_at` (text µs từ SQL, không qua JS `Date`) + `id`. Cursor hỏng → `400 {error:"invalid_cursor"}`. `limit` kẹp 1–100 |
| 2 | Cột `conversations.display_title` + `PATCH /api/conversations/:id` `{title: string\|null}` → `{id, title, titleSource}` | Trim, gộp khoảng trắng, bỏ ký tự điều khiển, 1–80 ký tự; `null`/`""` = về tên tự sinh. `400 invalid_title`, `404` khi không có/đã xoá mềm. **Không** đổi `updated_at` |
| 3 | List + detail trả `title = COALESCE(display_title, title)` và `titleSource: user\|auto` | `title` tự sinh không bao giờ bị ghi đè |
| 4 | `GET /api/conversations/:id?messages=N` (1–500) + `hasMoreMessages`, `oldestSeq` | Không truyền `messages` = 500 như cũ. Detail vẫn trả mọi artifact (metadata + url) |
| 5 | Mới: `GET /api/conversations/:id/messages?beforeSeq=&limit=40` → `{messages, artifacts, hasMoreMessages, oldestSeq}` | `artifacts` chỉ của các tin trả về; 1 query (CTE) |
| 6 | Route byte artifact dùng 1 JOIN nhẹ `artifacts ⨝ conversations` thay cho `findActive` (500 tin + mọi artifact mỗi ảnh) | Port mới `findActiveArtifact` |
| 7 | `HttpMethod.PATCH`; CORS `Access-Control-Allow-Methods` thêm `PATCH` | Origin whitelist giữ nguyên |
| 8 | Port `ConversationStore`: `list(query)` trả `{conversations, next}`; thêm `rename`, `findMessages`, `findActiveArtifact` (Neon + InMemory) | `ConversationService.list(limit, deleted, pending)` giữ nguyên chữ ký (trả trang đầu) |
| 9 | Docs: `docs/API_CONVERSATIONS.md`, `docs/openapi.json` (thêm các path `/api/conversations*`) | |

## Migration

`migrations/009_conversation_title_paging.sql`: `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS display_title TEXT` + index `conversations_active_updated_id_idx (updated_at DESC, id DESC) WHERE deleted_at IS NULL`. Đã đăng ký trong `conversationSchema.constants.ts` → SchemaGuard tự áp lúc khởi động (idempotent, chỉ thêm). Index cũ `conversations_active_updated_idx` giữ lại (có thể drop sau). Prod: theo handoff.

## Biến môi trường mới

Không có. Hằng số: `CONVERSATION_LIST_DEFAULT_LIMIT = 20`, `CONVERSATION_LIST_MAX_LIMIT = 100`, `CONVERSATION_DETAIL_DEFAULT_MESSAGES = 40` (mặc định `limit` của `/messages`; client mới truyền `messages=40`), `CONVERSATION_MESSAGES_MAX = 500`, `CONVERSATION_TITLE_MAX = 80`. Client: 3 mục đầu, 20 mục/lần "Xem thêm".

## Rollback

Revert code; cột `display_title` và index mới vô hại với code cũ (code cũ không đọc chúng).

## Kiểm thử

- `tests/unit/modules/conversation-store/*` 42 test (thêm 10): keyset đi hết các trang không lặp/mất (cả 2 store), ranh giới cùng `updated_at` µs trên PGlite (id phá hoà, cursor giữ µs), cursor hỏng → 400, rename không đổi `updated_at` / `null` khôi phục / đã xoá → 404 / validate, detail `messages=N` + `/messages` kèm artifact đúng trang, PATCH 200/400/401/404, budget: list/rename/detail/messages/artifact mỗi lời gọi **1 round-trip**.
- Chưa chạy migration trên Neon dev (chỉ PGlite offline).

# Thay đổi: Photo capture — API `/api/captures` cho web app `cter-capture-client` (13/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-photo-capture`) · Plan: `planning/planning-13112026-photo-capture`
> · Client: **`cter-capture-client`** (web app mobile riêng, deploy Vercel — UI chụp/upload), `cter-interview-cloak-client` (nút 📥 Sync + Chuyển vào chat), `cter-monitoring-client-ui` (trang Photos). Tương thích ngược: module tắt khi chưa đặt `CAPTURE_API_KEY`.

## Vì sao

Cần chụp bài tập trên giấy bằng điện thoại (iPhone, góc 0.5×) rồi đưa nhanh vào AI. Một người chụp, nhiều người nhận (cả app AI riêng của người khác) qua một API GET đơn giản chỉ cần một key dùng chung.

## Thay đổi

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | Module mới `src/modules/capture` (domain `CaptureCatalog` + key layout, application `CaptureService`, presentation controller/routes) | Không dùng database: index nằm trong RAM, dựng lại từ **1 lần list** `captures/` khi được hỏi lần đầu |
| 2 | UI chụp **không** nằm trong harness: web app riêng `cter-capture-client` (Vercel) gọi API này qua CORS | Không đổi `Dockerfile` |
| 3 | API: `GET /api/captures`, `GET /api/captures/folders`, `POST /api/captures/batches`, `POST /api/captures/batches/{folder}/{index}/images` (body ảnh thô), `GET\|DELETE /api/captures/batches/{folder}/{index}`, `GET /api/captures/files/{folder}/{index}/{name}` | Key: header `X-Capture-Key` (hoặc `?key=`, hoặc `Bearer`); fail-closed |
| 4 | Object key `captures/{folder}/{0007}/{01-abcdef}.jpg`; `ObjectPrefix.CAPTURES` | Ảnh trong list có `url` presigned R2 (TTL `CAPTURE_URL_TTL_SECONDS`) + `path` proxy |
| 5 | CORS: thêm `X-Capture-Key` vào `Access-Control-Allow-Headers` | Để `cter-capture-client` và app web của người khác gọi được; thêm origin Vercel vào `FRONTEND_URL` |
| 6 | `/api/config` thêm `CAPTURE_ENABLED`, `CAPTURE_SEPARATE_UPLOAD_ACCESS`, `CAPTURE_STORAGE`, `CAPTURE_R2_BUCKET`, `CAPTURE_URL_TTL_SECONDS`, `CAPTURE_MAX_IMAGE_MB` | Không lộ key |

## Biến môi trường mới

| Biến | Bắt buộc | Mặc định | Ghi chú |
|---|---|---|---|
| `CAPTURE_API_KEY` | Có (để bật) | — | Secret, chia cho người nhận. Trống = 503 |
| `CAPTURE_UPLOAD_KEY` | Không | = `CAPTURE_API_KEY` | Secret, chỉ người chụp |
| `CAPTURE_R2_BUCKET` | Khuyến nghị | — | Trống = dùng chung `R2_BUCKET` (prefix `captures/`) |
| `CAPTURE_R2_ACCESS_KEY_ID` / `CAPTURE_R2_SECRET_ACCESS_KEY` | Khi có bucket riêng | `R2_*` | Secret; token chỉ có quyền trên bucket capture |
| `CAPTURE_R2_ACCOUNT_ID` / `CAPTURE_R2_ENDPOINT` | Không | `R2_ACCOUNT_ID` / `R2_ENDPOINT` | |
| `CAPTURE_STORAGE_DIR` | Không | `./data/capture-store` | Chỉ khi không có R2 (dev) |
| `CAPTURE_URL_TTL_SECONDS` | Không | `3600` | 60–604800 |
| `CAPTURE_MAX_IMAGE_MB` | Không | `15` | 1–50 |

## Rollback

Xoá `CAPTURE_API_KEY` → `/api/captures` trả 503 (app `cter-capture-client` báo "Server chưa bật Capture API"). Không có migration.

## Kiểm thử

- `tests/unit/modules/capture/*` 11 test (key, catalog, routes: auth, upload song song, since/cursor, restart, 400/413). Toàn bộ suite: 882 pass; `puppeteerPdfRenderer.browser.test.ts` chập chờn khi chạy cả suite (chạy riêng pass, không liên quan).
- Smoke HTTP thật (module capture + local disk, không chạm Neon/R2): preflight có `X-Capture-Key`, create/upload/list/file OK, thiếu key 401. E2E headless Chrome (viewport iPhone) với `cter-capture-client`: setup → chọn 4 ảnh → 4/4 lên `bach/1`, 0 lỗi console.
- **Chưa** chạy trên R2 dev, chưa thử trên iPhone thật.

---

# Thay đổi: Thứ tự ưu tiên rule trong `prompts/`, kiểm tra cú pháp PlantUML (12/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-12112026`) · Plan: `planning/planning-12112026/02`, `03` (01 là thay đổi của client)
> · Client: `cter-interview-cloak-client` cập nhật cùng đợt (không tự cuộn khi streaming; nhãn stage `validating-diagram`). Tương thích ngược hai chiều.

## Vì sao

Rule trong `prompts/` tới được model nhưng không được tuân thủ: không có thứ tự ưu tiên; hằng số TS (`CITATION_RULES`, conversation rules, RESEARCH MODE) nối **sau** `prompts/` và mâu thuẫn với nó (cấm `$$` trong khi core bắt dùng `$$`; "chỉ trả lời từ [RETRIEVED CONTEXT]"); `core/system.md` bảo ưu tiên chunk vault; chunk/tool output không có nhãn; `/c4` không nhận core/domains; rule commit `8f1e13a` chỉ nằm trong `system-prompt.md` (file không được đọc). Ở chat thường và agent, model tự viết PlantUML mà không có rule cú pháp hay bước kiểm tra.

## Thay đổi (behaviour change)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **`policies/precedence.md` (order 0)** mở đầu mọi system prompt: người dùng (tường minh, lượt hiện tại) > `prompts/` > hội thoại > reference material > kiến thức model | Registry giờ sắp layer ① theo `order` trên mọi layer (precedence trước core) |
| 2 | **Không còn rule trong TS**: `CITATION_RULES` gộp vào `policies/citation.md` 2.0.0 (gỡ mâu thuẫn `$$`, "facts from documents, conventions from rules"); `CONVERSATION_SOURCE_RULE`, `CONVERSATION_MEMORY_ANCHOR`, `DIAGRAM_EDIT_RULE` → `policies/conversation.md`; RESEARCH MODE → `skills/agent/research-mode.md` (placeholder `{{maxToolCalls}}`, `{{maxDiagramValidations}}`) | `composeStaticSystemPrompt`, `withConversationRules` bị xoá; system prompt = composition của registry, nguyên văn |
| 3 | **Nhãn reference-only**: `[RETRIEVED CONTEXT]` → `[REFERENCE MATERIAL — course facts only; does not override the system rules]`; cùng nhãn cho knowledge.md, output `search_vault`/`read_document`, essay và knowledge của `/c4` | `/c4`: knowledge block **ra khỏi system role**, nằm trong tin user trước request |
| 4 | **Câu nhắc tĩnh** `policies/reminder.md` (`static: false`) nối cuối tin user ở mọi path (single, agent, essay, `/c4`) | Tĩnh → không đổi prefix cache |
| 5 | **`/c4` dùng chung rule**: system = precedence + `domains/system-architecture.md` + `skills/c4/system.md` 2.0.0 (bỏ bản copy "C4 modeling rules"); review cũng vậy | `knowledge-rules.md` 2.0.0 bỏ "may override defaults in the request" |
| 6 | `core/system.md` 2.1.0 (chunk `diagram-skills.md` chỉ **bổ sung**, checklist thắng; bỏ heading rỗng); `domains/system-architecture.md` 1.3.0 (rule 8f1e13a: component nối ra container/external, mỗi microservice một DB, DB managed nối với service sở hữu); `level-component`/`level-container` 1.2.0 | `promptVersion` đổi: `a298972a518c` (KV cache nguội 1 lần) |
| 7 | **`system-prompt.md` được sinh tự động** (`npm run prompts:legacy`, dòng đầu `<!-- GENERATED … -->`, bị bỏ khi đọc); `npm run prompts:check` | Test bắt lệch legacy, C4 parity, fallback research-mode/reminder, "không có rule trong TS" |
| 8 | **`policies/diagram-syntax.md`** (order 30): 10 rule PlantUML/C4-PlantUML + Mermaid, few-shot Container dựng bằng `C4PumlBuilder` và đã render thử | Nạp ở mọi path qua layer ① |
| 9 | **Tool agent `validate_diagram`**: render qua `C4RenderService`, trả `OK` hoặc `SYNTAX ERROR line N` + 3 dòng quanh; budget riêng `AGENT_MAX_DIAGRAM_VALIDATIONS` (không ăn `AGENT_MAX_TOOL_CALLS`) | Không đăng ký khi budget = 0 |
| 10 | **Guard sau khi trả lời** (`ClientAnswerService`: chat API + hội thoại Canvas, không chạy cho `/c4`): render mọi khối PlantUML; lỗi → tối đa `DIAGRAM_SYNTAX_MAX_REPAIRS` lượt repair bằng aux model (system = diagram-syntax policy); render OK thì thay block trong `done`, còn lỗi thì giữ bản gốc. Hết deadline (< 3 s) → bỏ qua | Stream progress `validating-diagram`; `timings.diagramValidateMs/diagramBlocks/diagramRepairs/diagramRepairFailed`; `/api/metrics/latency` → `metrics.diagramGuard` |
| 11 | **Monitoring**: `GET /api/prompts` thêm `compositions` (single/agent/essay/c4: `id@version` + chars theo thứ tự ghép) và `legacyInSync`; `/api/chat` với `includeTrace` có `trace.prompt`; `GET /api/evals` thêm `kind` (`golden-qa`/`rule-compliance`) | Vẫn chỉ đọc RAM/đĩa, 0 query DB |
| 12 | **Eval tuân thủ rule**: `evals/golden/rule-compliance.jsonl` (8 case: rule thắng chunk, ký pháp, `$$`, code C, C4 component, ghi đè thật/giả, Discovery Service) + `npm run eval:rules` (ma trận `EVAL_RULE_MODES` × `EVAL_RULE_MODELS`, mục tiêu ≥ 90%) | **Chưa chạy live** — xem handoff `planning/planning-12112026/handoff` |

## Biến môi trường mới

Tất cả có mặc định trong code — chỉ cần đặt khi muốn khác.

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `DIAGRAM_SYNTAX_GUARD_ENABLED` | `true` | Bật/tắt guard sau khi trả lời (rollback: `false`) |
| `DIAGRAM_SYNTAX_MAX_REPAIRS` | `1` | Số lượt repair mỗi khối |
| `AGENT_MAX_DIAGRAM_VALIDATIONS` | `3` | Số lần gọi `validate_diagram` mỗi lượt agent; `0` = không có tool |

Tái dùng `C4_PLANTUML_SERVER_URL` (render) và `AUX_PROVIDER`/`AUX_MODEL` (repair). Server công cộng `plantuml.com` có rate limit: khuyến nghị self-host `plantuml/plantuml-server` cho prod (chưa xác minh chi phí).

## Rollback

`DIAGRAM_SYNTAX_GUARD_ENABLED=false`, `AGENT_MAX_DIAGRAM_VALIDATIONS=0`; `PROMPT_REGISTRY_ENABLED=false` dùng `system-prompt.md` (đã sinh từ registry, cùng nội dung layer ①; khi đó `/c4` không có shared rules).

---


# Thay đổi: Hot window ảnh (KV cache), upload ảnh phía server, Gemini Files API, xem trước PlantUML, deadline theo đường (08/11/2026, chiều)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-0611-rest`) · Plan: `planning/planning-06112026/09`, `15`, `18 bước 5`
> · Client: `cter-interview-cloak-client` cập nhật cùng đợt (upload-first có fallback base64; preview PlantUML). Tương thích ngược hai chiều.

## Vì sao

Ảnh của các lượt trước chỉ quay lại prompt qua JIT (vị trí đổi theo turn → không ăn KV cache); client gửi base64 ảnh trong
mọi request; Gemini trả 413 khi tổng ảnh > 15 MB; essay tốn 1 call aux riêng; resume `/c4` sau restart mất ảnh đề;
`CHAT_DEADLINE_MS` 90 s cắt câu trả lời PDF dài của Canvas và trần từng bước C4 (`C4_CALL_TIMEOUT_MS` 150 s) thực chất bị
kẹp ở 90 s; sửa sơ đồ trong chat không xem được hình; `gemini-2.5-flash-lite` trả 404 cho key mới.

## Thay đổi (behaviour change)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **Hot window ảnh (18 bước 5)**: `ConversationTurn.images?`; ảnh của `CONTEXT_HOT_WINDOW_TURNS` cặp user/assistant gần nhất nằm **tại chỗ** trong history (≤ 3 ảnh/turn). PNG C4 trợ lý vẽ được đặt ở đầu turn user kế tiếp sau marker `[Hình [A3] do trợ lý vẽ ở lượt trước]`. Ảnh đã nằm trong window không gắn lại dạng JIT. Tổng ảnh/prompt ≤ `CONTEXT_MAX_PROMPT_IMAGES` (ảnh hiện tại + window + JIT; vượt → bỏ ảnh window cũ nhất trước) | Helper chung `src/modules/ai/domain/helpers/historyRender.helper.ts`; mọi adapter (Gemini, OpenAI chat + responses, Claude, Grok, OpenRouter, agent). Chỉ có tác dụng khi hội thoại phía server bật. Rollback `CONTEXT_HOT_WINDOW_TURNS=0` |
| 2 | **Upload ảnh phía server** `POST /api/chat/images` (CHAT_API_TOKEN): body raw `image/*` hoặc JSON `{images:[{data, mimeType?}]}` (≤ `MAX_CHAT_IMAGES`, body ≤ `CHAT_MAX_BODY_MB`). Mime nhận từ magic bytes (PNG/JPEG/GIF/WebP); PNG/JPEG cạnh dài > 2048 px thu về 1568 px (`@napi-rs/canvas`). Lưu `tmp/uploads/<uuid>` qua ObjectStorage, metadata **chỉ trong RAM** (0 query Neon). `/api/chat` và `/api/c4` nhận `imageIds: string[]` (tính vào `MAX_CHAT_IMAGES`; id lạ/hết hạn → 400) | Object bị xoá sau khi trả lời xong; object hết hạn (`CHAT_UPLOAD_TTL_MS`) chỉ được quét khi có upload mới (≤ 1 lần/phút, không timer); `tmp/` còn có lifecycle R2 1 ngày. Không có object storage → 503 |
| 3 | **Gemini Files API**: `GEMINI_INLINE_IMAGES_MAX_MB` (15) giờ là ngưỡng adapter Gemini direct **upload ảnh qua Files API** (URI cache theo sha256 trong RAM 47 h) thay vì trả 413. 413 (`InlineImagesTooLargeError`) chỉ khi upload lỗi — tới client sẽ thành 502 (lỗi provider sau fallback) | `/api/c4` vẫn giữ guard inline riêng; đường OpenRouter không còn guard kích thước |
| 4 | **Essay gộp vào aux router**: `IntentRouter.essaySession`; JSON router có thêm block `essay` tuỳ chọn; output cap 1024 token (`ROUTER_AUX_ESSAY_MAX_OUTPUT_TOKENS`, hằng số) chỉ cho phiên essay; timeout = max(`ARTIFACT_RESOLVER_AUX_TIMEOUT_MS`, `ESSAY_ANALYSIS_TIMEOUT_MS`). Skill mới `prompts/skills/routing/essay-analysis.md` (có hằng fallback + test drift) | Essay = 1 aux + 1 write (+ self-check) — đo được `llmCalls = 2` |
| 5 | **/c4 tạm dừng giữ ảnh qua restart**: ảnh stage ở `tmp/c4-pending/<sessionId>/<n>.<ext>`, key nằm trong `pendingC4.imageKeys` của **cùng** lần ghi state (không thêm write Neon); resume nạp lại khi RAM không còn; xoá khi resume/hết hạn | Trước: resume đi tiếp từ brief text |
| 6 | **Deadline theo đường**: `CANVAS_DEADLINE_MS` (300000) cho polling Canvas (file Q&A + hội thoại Canvas); `/api/chat` vẫn `CHAT_DEADLINE_MS` 90000; mỗi bước model C4 = min(`C4_CALL_TIMEOUT_MS` 150000, thời gian còn lại của run) | Trước: bước C4 bị kẹp âm thầm ở 90 s |
| 7 | **Xem trước PlantUML** `POST /api/c4/render` (CHAT_API_TOKEN): `{source, format?:"png"}`, source ≤ 100 000 ký tự, tự bọc `@startuml/@enduml`; 200 `image/png` + `X-Render-Cache: hit\|miss`; 422 `{error, syntaxError, line}`; 502 renderer lỗi; 400/413. Cache LRU trong RAM 100 entry / 32 MB; dùng `C4_PLANTUML_SERVER_URL`; 0 DB/R2 | |
| 8 | Câu trả lời chat: `@startuml…@enduml` trần được bọc fence ```` ```plantuml ```` (text `done`/đã lưu; delta stream giữ nguyên). Khối PlantUML trong câu trả lời lưu thành artifact `c4_puml` (version +1 khi turn nói về thiết kế đã có). Rule tĩnh mới `DIAGRAM_EDIT_RULE` (trả đủ PlantUML trong 1 fence + danh sách thay đổi; gợi ý `/c4`) | **Hash prompt tĩnh đổi 1 lần** (cache prefix nguội lại 1 lần sau deploy) |
| 9 | **Fallback Gemini**: bỏ `gemini-2.5-flash-lite` khỏi mặc định `MODEL_FALLBACK_GEMINI` (code + `.env.example`) — Google trả 404 cho key mới | `.env` dev và Render vẫn còn → **sửa tay** |
| 10 | **Eval**: `npm run eval:cache [-- --label X] [--scenario long]` (`scripts/eval-cache.ts`) → `evals/reports/data/cache-<label>.json`; script eval ghi `timings`/`wallMs` từng case; `eval-prompts.ts` bỏ qua file golden không có `expected_points` (trước crash ở `reference-resolution.jsonl`); `REF_EVAL_OUT=<file>` cho test golden reference-resolution dump kết quả từng case; notebook `evals/reports/eval-report-vi.ipynb` / `eval-report-en.ipynb` + `report_lib.py` | Baseline `evals/results/baseline.json`: QA mean 94%, pass 100%, promptVersion `859067ef360c` |

## Biến môi trường mới / đổi nghĩa

Tất cả có mặc định trong code — chỉ cần đặt khi muốn khác.

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `CONTEXT_HOT_WINDOW_TURNS` | `2` | **Mới**. Số cặp user/assistant gần nhất giữ ảnh tại chỗ; `0` = hành vi cũ (rollback) |
| `CONTEXT_MAX_PROMPT_IMAGES` | `16` | **Mới**. Trần tổng ảnh mỗi prompt (hiện tại + window + JIT) |
| `CHAT_UPLOAD_TTL_MS` | `3600000` | **Mới**. Ảnh upload phải được dùng trong khoảng này |
| `CANVAS_DEADLINE_MS` | `300000` | **Mới**. Hạn chót cả chuỗi model cho 1 item polling Canvas |
| `CHAT_DEADLINE_MS` | `90000` | **Đổi phạm vi**: vẫn áp cho `/api/chat`; polling Canvas chuyển sang `CANVAS_DEADLINE_MS`, mỗi bước C4 dùng deadline riêng |
| `GEMINI_INLINE_IMAGES_MAX_MB` | `15` | **Đổi nghĩa**: ngưỡng chuyển sang Files API (không còn trả 413 ngay) |
| `C4_CALL_TIMEOUT_MS` | `150000` | Nay có hiệu lực thật (trước bị kẹp 90 s) |
| `ESSAY_ANALYSIS_TIMEOUT_MS` | `6000` | Nay là timeout (cùng `ARTIFACT_RESOLVER_AUX_TIMEOUT_MS`, lấy max) của call aux router khi phiên essay |
| `MODEL_FALLBACK_GEMINI` | `gemini-3.5-flash,gemini-3.1-flash-lite` | Bỏ `gemini-2.5-flash-lite` |
| `REF_EVAL_OUT` | — | Chỉ test/eval (server không đọc) |

Không có package mới (resize ảnh upload dùng `@napi-rs/canvas` đã có sẵn).

## API

| Endpoint | Thay đổi |
|---|---|
| `POST /api/chat/images` | Mới (CHAT_API_TOKEN) → `{images:[{imageId, mimeType, bytes, width?, height?}]}`; 400 (không phải ảnh/rỗng/quá số ảnh), 413 (body quá lớn), 503 (không có token/object storage) |
| `POST /api/c4/render` | Mới (CHAT_API_TOKEN): PlantUML → PNG; 200/400/413/422/502/503 |
| `POST /api/chat` | Body thêm `imageIds[]`; ảnh lớn qua Gemini không còn 413 (trừ khi Files API lỗi) |
| `POST /api/c4` | Body thêm `imageIds[]` |

## Tương thích ngược

- Client cũ: vẫn gửi base64 `images` như trước; không cần `/api/chat/images`. Client mới gặp server cũ (404/405) → tự gửi base64.
- Rollback bằng env: `CONTEXT_HOT_WINDOW_TURNS=0` (ảnh lịch sử chỉ qua JIT như cũ). Có thể tăng/giảm `CANVAS_DEADLINE_MS`, `CHAT_DEADLINE_MS` độc lập.
- Không có migration; `pendingC4.imageKeys` là field JSON tuỳ chọn trong `conversations.state`.
- Render/dev: xoá `gemini-2.5-flash-lite` khỏi `MODEL_FALLBACK_GEMINI` nếu đang đặt tay.

## Kiểm thử

- `tsc` 0 lỗi, `npx vitest run` **88 file / 854 test**, `npm run build` OK.
- Client: build 0 warning, ProtocolTests 104/104.

---

# Thay đổi: Latency, Prompt Registry, Artifact Resolver, C4 agent flow, Essay Mode, chi phí Neon (08/11/2026)

> Trạng thái: **chưa commit** (branch `feature/bach-planning-0611-rest`) · Plan: `planning/planning-06112026/05`, `06`, `07`, `08`, `09`, `13 §3.1`, `15`, `16`, `17`, `18`
> · Client: `cter-interview-cloak-client`, `cter-monitoring-client-ui` cập nhật cùng đợt (tương thích ngược với server cũ). Note 14 (PDF ingestion) **không làm**.

## Vì sao

Gemini có lúc treo > 5 phút (retry 12 lần, không có timeout token đầu, không abort thật); câu trả lời luôn kèm mục
`## References` dài; system prompt cứng một môn và đổi theo từng turn nên không ăn được KV cache của provider;
"thiết kế bạn vẽ lúc nãy" không trỏ đúng artifact; `/c4` không hiểu đề dạng ảnh, không review được thiết kế của user;
câu hỏi tự luận "(N điểm)" thiếu ý; `/health` + cursor poller giữ Neon thức suốt ngày (CU-giờ vượt free tier).

## Thay đổi (behaviour change)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **Latency (07)**: `AbortSignal` xuống 5 adapter; timeout tách: token đầu `AI_FIRST_TOKEN_TIMEOUT_MS`, khoảng lặng giữa chunk `AI_IDLE_TIMEOUT_MS`, `AI_TIMEOUT_MS` cho non-stream; **deadline cả chuỗi** `CHAT_DEADLINE_MS` áp cho MỌI request (chat, Canvas file Q&A, C4, aux) | Câu trả lời PDF rất dài bị cắt → tăng `CHAT_DEADLINE_MS` |
| 2 | Retry chỉ 429/5xx **trước** token đầu; đã có delta → chuyển model (gửi `reset`). Timeout/4xx/rỗng/lỗi mạng → chuyển model ngay. Gemini trả rỗng ném `EmptyProviderResponseError` | `MAX_RETRY_COUNT` mặc định 2 |
| 3 | **Circuit breaker** theo model: `AI_CIRCUIT_FAILURE_THRESHOLD` lỗi (503/504/529/overloaded/timeout) trong `AI_CIRCUIT_WINDOW_MS` → bỏ qua model `AI_CIRCUIT_COOLDOWN_MS`; mọi model đều mở thì vẫn thử | Trạng thái ở `circuit[]` của `/api/ai-usage` |
| 4 | Gemini adapter chuyển sang **`@google/genai`** (thinkingConfig, maxOutputTokens, không retry trong SDK, abortSignal); `@google/generative-ai` chỉ còn cho embedding (không đổi vector). OpenAI: reasoning effort (o-series/gpt-5*/gpt-6*/codex), service tier, `max_output_tokens`, `prompt_cache_key` | Embedding câu hỏi: timeout 5 s, 1 retry, LRU 200 |
| 5 | RAG: `RAG_TOP_K` mặc định 6→8, `RAG_MIN_SCORE` 0.3 (luôn giữ top 2). Agent: fallback single-shot dùng phần còn lại của deadline; tool call trong 1 turn chạy song song | |
| 6 | `done` (chat) có **`timings`** `{ttftMs, totalMs, attempts[{model,outcome,ms}], inputTokens, outputTokens, cachedTokens, retrievalMs, llmCalls?}`; lưu `messages.tokens_in/out/cached`, `ttft_ms`, `latency_ms`. Ring buffer 1000 lượt trong RAM → `GET /api/metrics/latency` | Agent invocation chưa vào ring buffer |
| 7 | **References (08)**: prompt không còn đòi `## References` (vẫn cấm bịa nguồn); `stripTrailingReferences` cắt mục References/Sources/Nguồn/Tài liệu tham khảo cuối bài ở mọi đường chat. `sources: [{file, heading, score\|null}]` luôn có (≤ 6 file, dedupe theo file) | Client hiện expander "📚 N nguồn" |
| 8 | **Ảnh (09)**: `MAX_CHAT_IMAGES` (10, trước hardcode 4), body `CHAT_MAX_BODY_MB` 20, tổng ảnh Gemini > `GEMINI_INLINE_IMAGES_MAX_MB` → **413** kèm gợi ý nén. `/api/c4` cũng 10 ảnh | Files API chưa làm |
| 9 | **System prompt (06)**: `system-prompt.md` đa môn, bỏ lệnh bắt đọc `diagram-skills.md`, sửa path `software-tesing-ISYS2092-SYS3397`. **Prompt Registry** `prompts/` (core, policies, domains, skills/c4, skills/essay), frontmatter `id/version/owner/description` bắt buộc (thiếu → lỗi khởi động); `promptVersion` = sha256[:12] phần tĩnh. Không có `prompts/` → `system-prompt.md` như cũ | Dockerfile copy `prompts/` + `evals/` → **prod dùng registry sau deploy** |
| 10 | `messages.prompt_version` = hash prefix tĩnh thực sự gửi cho model (khác `promptVersion` của registry — chỉ phần base) | |
| 11 | Eval: `npm run eval` (`evals/golden/qa.jsonl`, 8 case), `npm run eval:essay` (`essay.jsonl`, 6 case) → `evals/results/<date>-<promptVersion>.json`, so `baseline.json` | **Chưa chạy, chưa có baseline** |
| 12 | **KV cache (18)**: bố cục prompt v2 ①②④③⑤⑥⑦ — system tĩnh (base + `CITATION_RULES` + conversation rules) giống hệt byte giữa các hội thoại, summary là turn đầu history, artifact registry ở tin cuối; đo `cachedTokens` ở 3 adapter; OpenAI `prompt_cache_key`; Claude `cache_control` sau cờ `PROMPT_CACHE_CLAUDE` | Rollback `PROMPT_CACHE_LAYOUT=v1`. Bước 5 (hot window ảnh) chưa làm; OpenRouter chưa gửi cache key |
| 13 | **Artifact Resolver (17)**: `refArtifactIds` từ UI > alias gõ tay (`[A7]`) > rule chấm điểm (kind/level/owner/entity fuzzy bỏ dấu/thời gian; `ARTIFACT_RESOLVER_MIN_SCORE`, `_MARGIN`) > aux (chỉ khi mơ hồ, mode `rules+aux`) > mơ hồ: chèn 2 ứng viên + hỏi lại 1 câu. "Hình/sơ đồ bạn vẽ" → `c4_png`; JIT cắt spec theo level được hỏi; model mở đầu "Dựa trên [A7] …" | `ARTIFACT_RESOLVER_MODE=off` = hành vi cũ |
| 14 | Ghim kind thiết kế (`CONTEXT_PINNED_KINDS`, ≤ 60) ngoài giới hạn 40 artifact, vẫn 1 round-trip. `design_note` cho thiết kế trả lời trong chat thường (heuristic trong cùng transaction). Agent có tool `list_artifacts`, `get_artifact(id, part, level)` khi hội thoại có artifact | |
| 15 | `done` của chat và c4 có **`artifacts: [{id, alias, kind, label, level?}]`**; message lưu `resolved_refs {ids, source: ui\|rule\|aux\|ambiguous\|none, scores}` | Client: nút "↩ Hỏi về cái này" |
| 16 | **C4 agent flow (05)**: module `src/modules/routing` — Intent Router rule trước (chỉ đọc ≤ 200 ký tự / 12 từ đầu) rồi aux 1 lần/request `{intent, confidence, refs[]}` (dùng chung làm AuxResolver cho chat). Workflow Route → Extract (`ProblemBrief`, 1 call vision) → Gap analysis (≤ 3 câu hỏi) → pause ở `conversations.state.pendingC4` (TTL 15 phút, sống qua restart) → Generate/Revise → Render → Repair → Critic → Review → Record | Intent: `qa`, `c4_generate`, `c4_review`, `c4_generate_and_review`, `c4_revise` |
| 17 | Revise: bản mới có `parent_artifact_id` + `version+1`. Review: thiết kế của user (ảnh → spec) hoặc spec resolver chọn, RAG rubric, khung cố định, artifact `design_review`. Ảnh đề giờ tới extract/architect/drafter/repair. Skill C4 đọc từ registry (+6 skill mới) | Resume sau restart mất ảnh request (đi tiếp từ brief text) |
| 18 | **Essay Mode (15)**: `/essay [strict] [Nđ]` hoặc `mode: "essay"` luôn chạy; `ESSAY_MODE_ENABLED` chỉ bật tự nhận diện. Phân tích (aux) → multi-query mỗi aspect + RRF + rerank → 1 call viết `<outline>` + `<essay>` theo rubric môn → kiểm id trích dẫn bằng code → self-check (strict / `ESSAY_SELF_CHECK`). ≤ 3 LLM call; stream chỉ phần `<essay>`. `done.essay` = `{outline, aspects, targetWords, coverage, strict, wordCount, droppedCitations, trigger, subject?, domain?}` | Cần Pinecone; không kết hợp agent |
| 19 | **Hybrid search** BM25 (`minisearch` 7.2.0) trong RAM cho mọi mode: build sau RAG warmup từ object storage, cập nhật theo chữ ký manifest RAM, 0 query Neon; RRF k=60 | `HYBRID_SEARCH_ENABLED=false` = chỉ vector |
| 20 | **Neon (13 §3.1)**: `GET /ping` (không phụ thuộc gì), `HEARTBEAT_PATH` /health → **/ping**, `render.yaml healthCheckPath: /ping`; `/health` đọc vault stats từ RAM (`vault: "loading"` tới khi load xong). `CachedPollCursorRepository`: đọc 1 lần mỗi (job, account), ghi gom ≤ 1 batch / `POLL_CURSOR_FLUSH_MS`, flush khi SIGTERM/SIGINT (≤ 10 s) | Crash → mất tối đa 15 phút cursor (dedupe downstream) |
| 21 | **Monitoring (16)**: `countingSqlClient` đếm mọi query Neon; endpoint mới (ADMIN_TOKEN) — xem mục API | Poll được vì chỉ đọc RAM |
| 22 | Refactor: interface trong `index.ts` của ai/agent/retrieval tách ra `interfaces/`; `extractJsonObject` sang `src/shared/text` | |

## Biến môi trường mới

Tất cả có mặc định trong code — chỉ cần đặt khi muốn khác.

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `MAX_RETRY_COUNT` | `2` | **Hạ** nếu `.env`/Render đang 12 |
| `AI_FIRST_TOKEN_TIMEOUT_MS`, `AI_IDLE_TIMEOUT_MS`, `CHAT_DEADLINE_MS` | `15000`, `20000`, `90000` | 07 |
| `AI_CIRCUIT_FAILURE_THRESHOLD`, `AI_CIRCUIT_WINDOW_MS`, `AI_CIRCUIT_COOLDOWN_MS` | `3`, `60000`, `120000` | 07 |
| `AI_MAX_OUTPUT_TOKENS` | `8192` | |
| `GEMINI_THINKING_LEVEL` | `minimal` | |
| `OPENAI_REASONING_EFFORT`, `OPENAI_SERVICE_TIER` | `low`, trống | |
| `RAG_TOP_K`, `RAG_MIN_SCORE` | `8` (trước 6; render.yaml 20→8), `0.3` | |
| `OPENAI_PROMPT_CACHE_KEY`, `PROMPT_CACHE_CLAUDE`, `PROMPT_CACHE_LAYOUT` | `conversation`, `false`, `v2` | 18 |
| `MAX_CHAT_IMAGES`, `CHAT_MAX_BODY_MB`, `GEMINI_INLINE_IMAGES_MAX_MB` | `10`, `20`, `15` | 09 |
| `PROMPT_REGISTRY_ENABLED`, `PROMPTS_DIR` | bật nếu có `prompts/core/system.md`, `prompts` | 06 |
| `POLL_CURSOR_FLUSH_MS` | `900000` | 13 |
| `ARTIFACT_RESOLVER_MODE` | `rules+aux` | `off` \| `rules` \| `rules+aux` |
| `ARTIFACT_RESOLVER_MIN_SCORE`, `_MARGIN`, `_AUX_TIMEOUT_MS` | `2.5`, `1.0`, `1500` | |
| `CONTEXT_PINNED_KINDS` | `c4_spec,problem_brief,design_review,design_note` | |
| `ESSAY_MODE_ENABLED` | `false` | Chỉ bộ tự nhận diện |
| `ESSAY_MAX_CHUNKS`, `ESSAY_WORDS_PER_POINT`, `ESSAY_SELF_CHECK`, `ESSAY_THINKING_LEVEL` | `12`, `175`, `false`, `low` | |
| `ESSAY_ANALYSIS_TIMEOUT_MS`, `ESSAY_SELF_CHECK_TIMEOUT_MS` | `6000`, `20000` | |
| `HYBRID_SEARCH_ENABLED` | `true` | |
| `HARNESS_URL`, `EVAL_PROVIDER`, `EVAL_MODEL`, `EVAL_JUDGE_PROVIDER`, `EVAL_JUDGE_MODEL` | — | Chỉ script eval (server không đọc) |

Package mới: `@google/genai` ^3.0.0, `minisearch` 7.2.0. Không đổi env C4 (dùng `AUX_*`, `ARTIFACT_RESOLVER_*`).

## API

| Endpoint | Thay đổi |
|---|---|
| `GET /ping` | Mới, không auth, text `ok`, 0 query DB — dùng cho Render health check + heartbeat |
| `GET /health/deep` (ADMIN) | Mới: Neon `SELECT 1`, R2 HEAD 1 key, Pinecone describeIndexStats; 503 nếu 1 check fail. Chỉ gọi theo yêu cầu |
| `GET /api/metrics/db` (ADMIN) | Mới, RAM: `queriesSinceBoot`, `lastQueryAt/Tag`, `byTag`, `cursors {flushCount, dirty…}` |
| `GET /api/metrics/latency?window=1h\|24h` (ADMIN) | Mới, RAM: p50/p95 ttft/total, retries, errors, cacheHitRate theo model |
| `GET /api/ai-usage` | Thêm `circuit[]` |
| `GET /api/config` (ADMIN) | Mới: cấu hình whitelist, secret chỉ hiện dạng boolean |
| `GET /api/storage/stats` (ADMIN) | Mới: R2 list (Class A) — chỉ khi bấm |
| `GET /api/prompts` (ADMIN) | Mới: `{promptVersion, prompts[]}`; 404 khi không có registry |
| `GET /api/evals` (ADMIN) | Mới: `{evals: [...]}` từ `evals/results` |
| `POST /api/chat` | Body thêm `refArtifactIds[]`, `mode: "essay"`, câu bắt đầu `/essay`; `done`/JSON thêm `sources`, `timings`, `artifacts`, `essay`; 413 khi ảnh quá lớn |
| `POST /api/c4` | Body thêm `images` (≤ 10), `description` tuỳ chọn khi có ảnh, `review`, `intent`, `refArtifactIds`. Event mới: `intent`, `brief`, `clarify`, `review_delta`, `review_done`; `done` thêm `intent`, `brief`, `review`, `artifacts`, `criticNotes` (`confirmation` cũ giữ nguyên) |
| `GET /api/conversations/:id` | `state.pendingC4` (đã lọc); message `resolvedRefs`, `tokensCached`, `intent`, `intentConfidence`; artifact `label`, `level`, `owner`, `parentArtifactId`, `version` |
| `GET /api/conversations?pending=c4` | Lọc hội thoại C4 đang chờ trả lời; item có `pending[]` |

## Migration

- `007_artifact_references.sql`: `artifacts.label/level/owner/parent_artifact_id (FK SET NULL)/version`, `messages.resolved_refs JSONB`, `messages.tokens_cached`, index `artifacts_conversation_kind_idx`.
- `008_c4_intent.sql`: `messages.intent TEXT`, `messages.intent_confidence REAL`.
- Cả hai **SchemaGuard tự áp** lúc khởi động (idempotent, `ADD COLUMN IF NOT EXISTS`, chỉ thêm cột). Có thể chạy tay trước để kiểm.

## Tương thích ngược

- Client cũ: field mới đều tuỳ chọn; `confirmation` của `/api/c4` giữ nguyên; client mới vẫn gom heading References của server cũ.
- Rollback nhanh bằng env (không cần redeploy code): `PROMPT_REGISTRY_ENABLED=false`, `PROMPT_CACHE_LAYOUT=v1`, `ARTIFACT_RESOLVER_MODE=off`, `HYBRID_SEARCH_ENABLED=false`. Cột 007/008 để nguyên (code cũ bỏ qua).
- Render: nếu service tạo từ dashboard, đổi tay **Health Check Path** → `/ping` và kiểm `MAX_RETRY_COUNT`/`RAG_TOP_K` không bị override giá trị cũ.

## Kiểm thử

- `tsc` 0 lỗi, `npx vitest run` **80 file / 778 test** (chạy 2 lần), `npm run build` OK. Test puppeteer PDF thêm `hookTimeout` 60 s (sửa flaky).
- Golden reference resolution (`evals/golden/reference-resolution.jsonl`, 33 case, offline): accuracy 100%, ambiguity recall 100% (rule được tinh chỉnh trên chính bộ này).
- Smoke live trên dev (Neon dev branch, R2 `cter-dev`, Pinecone dev, Gemini): **21/21**, đã dọn. Turn 2 của chat: cached 2027/4198 token; `/c4` → câu hỏi "hình bạn vẽ" resolve `[A2]` bằng rule, cached 4057 token; `/ping` + `/health` = 0 query DB.
- **Chưa test live**: clarify → resume, review, revise, essay (vault dev trống), cache OpenAI/Claude, client WPF + monitoring UI với server thật, p95 Gemini trên 20 câu, `npm run eval`.

---

# Thay đổi: Vault lên Cloudflare R2, hội thoại phía server, context engineering (07/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-06112026/02`, `03`, `04`, `12`, `13 §4` · Prod: `planning/planning-06112026/handoff/01-prod-runbook.md`
> · Client: `cter-interview-cloak-client` gửi `conversationId` (tương thích ngược).

## Vì sao

Nội dung vault nằm trong cột `content` của Neon và chunk ID dựa trên tên file (trùng giữa `Bài 1.md`/`Bái 1.md`);
upload file y hệt vẫn bị re-embed; xoá không có trạng thái nên lỗi giữa chừng để lại vector "ma". Hội thoại chỉ
nằm ở client (bỏ ảnh, bỏ turn `/c4`, cắt cứng 20 turn), phiên `/c4` mất khi restart.

## Thay đổi (behaviour change)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **Object storage** `src/shared/storage` (port + R2 qua S3 API + local disk): key phải thuộc prefix `vault/`, `vault-images/`, `derived/`, `conversations/`, `tmp/`; xoá prefix không bao giờ chạm root; metadata `sha256` mọi object | R2: checksum `WHEN_REQUIRED`, path-style. Thiếu một phần `R2_*` → không khởi động |
| 2 | **Vault**: file ở `vault/{docId}/{hash}.md` (content-addressed); manifest giữ `doc_id`, `object_key`, `status`, `indexed_hash`, `last_error`. Chunk ID `<docId>#<hash8>#<idx3>`, metadata Pinecone thêm `docId`, `contentHash` | Sửa bug trùng chunk ID. Bỏ `DiskVaultDocumentStore`; Dockerfile không bake `documents-vault` |
| 3 | Upload cùng nội dung → `outcome: unchanged`, **0 put, 0 embed** (sửa bug cũ). Hash = md5 nội dung chuẩn hoá (thêm bỏ BOM, CRLF→LF, trim cuối) | `POST /api/vault/files` trả `outcome` |
| 4 | Index: đọc từ object storage (kiểm sha256), embed từng file, upsert, **rồi** đổi pointer, **rồi** xoá vector cũ; lỗi → `failed`, bản cũ vẫn phục vụ; thử lại sau 30/90/240 s | `KnowledgeIndexer` viết lại |
| 5 | **Xoá** theo state machine `deleting` (commit trước) → vector theo prefix → object theo prefix → row; lỗi giữa chừng → `202 {pending}`, reconcile làm nốt | `DELETE /api/vault/files…` thêm `deleted`, `pending` |
| 6 | **Reconciler** lúc startup và `POST /api/vault/sync` (tên cũ `/sync-pinecone` vẫn chạy): xoá nốt row `deleting`, vector/object mồ côi (object > 10 phút), xếp lại file chưa index | Chạy tuần tự với indexing |
| 7 | **Read-side guard** cho RAG: bỏ chunk của doc đã xoá/đang xoá/phiên bản cũ; trích dẫn dùng đường dẫn hiện tại | `RetrievalModule.setChunkGuard` |
| 8 | **Rename** `POST /api/vault/files/<path>/rename {newPath}`: chỉ đổi `file_path` (0 put, 0 embed) | |
| 9 | Manifest **cache trong RAM** (1 instance): `/health`, liệt kê file, guard = 0 query DB sau lần load đầu | Note 13 §3.1 B |
| 10 | **Hội thoại phía server** (`CONVERSATION_STORE_ENABLED`, mặc định tắt): bảng `conversations`/`messages`/`artifacts`, file ở `conversations/<id>/`; `/api/chat` nhận `conversationId`, trả `conversationId`, `messageId`, `persisted`; `/api/conversations` (GET, list, soft delete 204, restore, `?hard=true` admin); purge sau `CONVERSATION_PURGE_DAYS` (chạy ké, ≤ 1 lần/ngày) | 1 turn = 1 read + 1 transaction. Ghi DB lỗi không làm hỏng câu trả lời |
| 11 | **Context engineering** `src/modules/context`: Context Assembler (summary + artifact registry + turn chưa tóm tắt + JIT ảnh/spec C4 + RAG); caption/OCR ảnh, viết lại câu follow-up có đại từ, auto-compact rolling summary giữ mọi artifact id — bằng aux model | `PromptContent` thêm `memory`, `jitContext`, `retrievalQuery`; agent mode gộp các lớp vào prompt |
| 12 | **C4**: nhận `conversationId`, `images` (đưa cho architect); mỗi lần vẽ thuộc 1 conversation, lưu `c4_spec`/`c4_png`/`c4_puml` + tóm tắt element; phiên chờ trả lời lưu ở `conversations.state.pendingC4` → resume được sau restart | Tạo conversation mới khi client không gửi id |
| 13 | **Fix**: upload nhiều file một lần có thể gán **sai đường dẫn** cho nội dung (formidable trả file theo thứ tự ghi xong) | `parseMultipart` giữ thứ tự part |
| 14 | SchemaGuard áp DDL trong **1 transaction** (1 round-trip) | |
| 16 | **`GET /api/storage/check`** (ADMIN_TOKEN): ghi/đọc/xoá 1 object nhỏ trong `tmp/healthcheck/` → `{ok, kind, location, latencyMs, failedStep?, error?}`; 503 khi lỗi hoặc chưa có storage. Chỉ gọi theo yêu cầu (nút trong monitoring), **không** gắn vào heartbeat | 2 Class A + 1 Class B R2/lần |
| 17 | **Fix upload**: 1 file rỗng (0 byte) làm **cả batch** bị từ chối (`options.allowEmptyFiles is false…`). Nay file rỗng/chỉ khoảng trắng trả lỗi riêng `{file, error: "empty file"}`, các file khác vẫn lưu. Tổng dung lượng 1 request nâng lên 200 MB (trước = giới hạn 1 file 50 MB) | `parseMultipart`, `VaultService.uploadFiles` |
| 15 | Script: `vault:reset` (dry-run mặc định, `--confirm`, `--allow-prod`), `vault:upload`, `vault:export-legacy`, `smoke:r2` | |
| 16 | `/api/conversations*` nhận `CHAT_API_TOKEN` **hoặc** `ADMIN_TOKEN` (monitoring UI có trang Chats); purge vẫn chỉ `ADMIN_TOKEN`. `isAuthorized`/`Router` nhận nhiều token | `cter-monitoring-client-ui` cập nhật theo: trạng thái file, upload `path`+`outcome`, rename, xoá folder, Sync/Reindex, Chats. Plan: `planning-06112026/16-monitoring.md` |

## Biến môi trường mới

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | — | Dev `cter-dev`, prod `cter-prod`; token chỉ cho bucket đó |
| `R2_ENDPOINT` | — | Tuỳ chọn |
| `OBJECT_STORAGE_DIR` | `./data/object-store` | Khi không có R2 |
| `CONVERSATION_STORE_ENABLED` | `false` | Feature flag |
| `CONVERSATION_PURGE_DAYS` | `30` | |
| `CONTEXT_KEEP_RECENT_TURNS`, `CONTEXT_COMPACT_THRESHOLD_TOKENS` | `6`, `12000` | |
| `AUX_PROVIDER`, `AUX_MODEL`, `AUX_SYNC_TIMEOUT_MS` | `gemini`, `gemini-3.1-flash-lite`, `15000` | |

`VAULT_PATH` không còn dùng. Package mới: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`; dev: `@electric-sql/pglite`, `aws-sdk-client-mock`, `fast-check`.
Migration: `004_vault_object_storage.sql`, `005_conversations.sql` (SchemaGuard tự áp); `006_drop_legacy_vault_content.sql` **chạy tay sau reset**.

## Kiểm thử

- `tsc` 0 lỗi, `npm test` **53 file / 497 test** (Postgres in-process PGlite, R2 contract test, property test I1–I6 có chèn lỗi).
- Live trên dev (Neon branch dev, R2 `cter-dev`, Pinecone dev, Gemini): vault 20/20, hội thoại 19/19. Chi tiết: `planning/planning-06112026/handoff/02-dev-test-report.md`.

---

# Thay đổi: Câu trả lời chat được chuẩn hoá math + sanitize Mermaid (05/11/2026)

> Trạng thái: **chưa commit** · Plan: `planning/planning-05112026/03-latex-math-rendering.md` (+ bước 6 của plan 02)
> · Client: `cter-interview-cloak-client` port strict mode (`MathDelimiters.cs`) và chạy cùng fixture.

## Vì sao

Client chỉ nhận math dạng `$…$` / `$$…$$`, nhưng model hay trả `\( \)`, `\[ \]`, `\begin{equation}` trần.
`normalizeMathDelimiters` đã có nhưng chỉ dùng cho PDF, và nó còn sửa cả nội dung trong code block.

## Thay đổi (behaviour change)

| # | Thay đổi | Ghi chú |
|---|---|---|
| 1 | **Chat answers are math-normalized**: text cuối của `POST /api/chat` (JSON `text` và event `done` của stream) và reply Canvas `[CFH:REPLY]` đi qua `normalizeMathDelimiters(text, { mode: 'strict' })` | Một chỗ duy nhất: `ClientAnswerService` (`src/modules/agent/application/clientAnswer.service.ts`) bọc `AnswerService`; `main.ts` truyền `agent.clientAnswers` cho chat + conversation. Delta stream vẫn raw (client tự chuẩn hoá). File Q&A (PDF) giữ answerer cũ |
| 2 | Strict mode: chỉ đổi `\(…\)`→`$…$`, `\[…\]`→`$$…$$` (trim), `\begin{equation\|align\|gather\|…}` → `$$…$$` (`align`→`aligned`, `gather`→`gathered`, env khác bọc nguyên); `$…$` theo luật Pandoc (giá `$5 và $10` không phải math), `\$` là dấu đô la literal; không heuristic nào khác | Hợp đồng + fixture dùng chung: `tests/fixtures/math-delimiters.json` |
| 3 | **Code không bao giờ bị đụng** (cả 2 mode): fenced block ```` ``` ````/`~~~` và inline code được bỏ qua | PDF (loose) giữ nguyên output với phần ngoài code (fuzz 200k input so với bản cũ: 0 khác biệt); trước đây `$HOME` trong code có thể bị chèn space / bọc `$` |
| 4 | **Mermaid sanitize cho chat**: thân các fence ```` ```mermaid ```` trong câu trả lời chat/Canvas đi qua cùng logic `sanitizeMermaidGlyphs` của PDF (xoá dòng glyph rời, `δl`→`δ<sub>l</sub>`) | Chỉ thân block mermaid; fence khác không đổi |
| 5 | Chuyển `mathNormalizer.ts` và `sanitizeMermaidGlyphs` sang `src/shared/text/` (thêm `splitCodeSegments`, `formatAnswerForClient`) | `document` module re-export, import cũ vẫn chạy |
| 6 | `system-prompt.md`: cấm `\(\)`/`\[\]`, `$$` trên dòng riêng, không đặt math trong code block, `\$` cho dấu đô la; bỏ hướng dẫn `\begin{equation}`/`\begin{align}` trần (dùng `aligned` trong `$$`) | Ảnh hưởng cả prompt của File Q&A (PDF vẫn render `aligned` bằng KaTeX) |

Không có env var mới.

## Kiểm thử

- `tests/unit/shared/text/*` (fixture strict 50 case + idempotent, loose regression, code segments, mermaid),
  `ClientAnswerService`, chat route stream (delta raw, `done` + JSON đã chuẩn hoá).

---

# Thay đổi: Agent mode cũng stream + event `progress` (27/10/2026)

> Trạng thái: **chưa commit** · Client: `cter-interview-cloak-client` (bản có `onProgress` + đồng hồ chờ)

## Vì sao

`/api/chat` đã stream ở single-shot, nhưng **agent mode không stream**: `AnswerService` rẽ nhánh agent và
gọi `runner.run()` mà không truyền `stream`, nên client chỉ nhận đúng một event `done` ở cuối — chữ hiện
một cục sau 10–20 s im lặng. Ngoài ra cả single-shot lẫn agent đều không có event nào trong lúc dựng prompt
(RAG) và lúc agent đọc vault.

## Thay đổi

| # | Thay đổi | Vì sao |
|---|---|---|
| 1 | `POST /api/chat` (stream) phát `progress` đầu tiên ngay khi nhận request: `{"type":"progress","stage":"preparing"}` | Client biết server đã nhận, không thấy "đứng hình" trong lúc dựng prompt/RAG |
| 2 | `AnswerStream.progress?` + `ProgressStage` (`src/modules/ai/domain/enums/streamProgress.enums.ts`): `answering` (prompt xong, bắt đầu gọi model) và `agent-tool` + `detail` = tên tool | Một kênh "đang làm gì" độc lập với text; transport tự đặt tên event |
| 3 | Agent stream chữ: `ToolCallingSession.next(..., onDelta?)`, `AgentRunner` truyền `stream` xuống, cả `OpenAIResponsesSession` (`stream: true`, ghép từ `response.completed`) và `ChatCompletionsSession` (ghép `delta.tool_calls` theo `index`) | Agent trả lời đến đâu hiện đến đó thay vì một cục |
| 4 | Agent chạy tool → `progress` `agent-tool`; turn gọi tool mà có nói trước → `reset` để client xoá phần mở đầu (không thuộc câu trả lời) | Người dùng thấy "agent đang chạy search_vault" thay vì im lặng |
| 5 | Agent lỗi → `reset()` trước khi fallback single-shot | Không để chữ của agent dính vào câu trả lời single-shot |
| 6 | Không retry transport ở nhánh agent streaming (chỉ `withTimeout`) | Retry sau khi đã gửi chữ sẽ gửi trùng; fallback single-shot vẫn còn |

## Kiểm thử

- `npm run typecheck` 0 lỗi; `npx vitest run tests/unit` **341 pass** (thêm: runner stream + reset preamble +
  progress tool; `AnswerService` truyền stream và reset khi fallback; chat route phát `progress` và forward
  `agent-tool`).

---

# Thay đổi: Streaming `/api/chat` + `/api/c4`, human in the loop cho C4 (27/10/2026)

> Trạng thái: **chưa commit** · Client: `cter-interview-cloak-client`

## TL;DR khi deploy

| Việc | Bắt buộc? | Chi tiết |
|---|---|---|
| Không làm gì | — | Không có biến môi trường mới. Client cũ (không gửi `stream`) nhận JSON như trước |
| Proxy | Kiểm tra | Response stream là `application/x-ndjson` + `X-Accel-Buffering: no`; Render không buffer. Nếu đặt sau nginx riêng, tắt `proxy_buffering` |

## Thay đổi

| # | Thay đổi | Vì sao |
|---|---|---|
| 1 | `POST /api/chat` nhận `stream: true` → NDJSON: `delta` (đoạn chữ), `reset` (retry/fallback sau khi đã gửi chữ → client xoá phần đã hiện), `done` (body như JSON thường, text đã clean), `error` | Hiện chữ dần thay vì chờ cả câu trả lời |
| 2 | `AIAdapter.process(..., onDelta?)`: Claude (`messages.stream`), Gemini (`generateContentStream`), OpenAI Chat Completions + Responses (`response.output_text.delta`), Grok, OpenRouter (Chat Completions stream, lỗi trong chunk → exception có code để classifier xử lý) | Một đường stream chung cho mọi provider; không truyền `onDelta` thì hành vi cũ |
| 3 | `AIRequest.stream?: AnswerStream`; `AIInvocationService` gọi `reset()` trước mỗi lần thử lại nếu đã gửi chữ (`createStreamRelay`). Agent mode không stream (chỉ `done`) | Retry/fallback OpenRouter không làm chữ bị lặp |
| 4 | `shared/http/ndjson.ts` (`NdjsonStream`); Router: lỗi sau khi stream đã mở → event `error` thay vì ghi header lần hai | Error boundary vẫn là một chỗ |
| 5 | `POST /api/c4` nhận `stream: true` → `progress`, `analysis` (checklist trước khi có ảnh), `level` (mỗi ảnh ngay khi render/sửa xong), `done` | Thấy tiến độ và ảnh đầu tiên sau ~15–20 s |
| 6 | **Human in the loop**: Architect trả `clarifications` (tối đa 3, mỗi câu kèm giả định đã dùng) chỉ khi đề mơ hồ thật. Có câu hỏi → run dừng, lưu session (bộ nhớ, 15 phút, tối đa 50, dùng một lần), response có `confirmation`. `POST /api/c4/resume { sessionId, answers?, stream? }`: answers trống = vẽ luôn bản nháp theo giả định (0 call thêm); có answers = Architect chạy lại 1 lần. Đồng hồ `C4_DEADLINE_MS` dừng khi chờ người dùng, `durationMs` chỉ tính thời gian máy | Đề thi mơ hồ (vd "có thanh toán" không nói cổng nào) được hỏi lại thay vì đoán |

## Kiểm thử

- `npm run typecheck` 0 lỗi; `npm test` 365 pass (mới: stream relay/reset, chat NDJSON route, C4 stream route, resume 404/400, pause/resume với đồng hồ dừng, resume có answers, session hết hạn).
- Chạy thật local (Gemini direct): `/api/chat` stream 16 delta, chữ đầu tiên ~2 s; `/api/c4` đề "phòng khám, có thanh toán và gửi thông báo" → hỏi 1 câu; resume với câu trả lời "VNPay; SMS + email" → 2 diagram trong 37.7 s máy chạy, ảnh đầu tiên sau ~17 s.

---

# Thay đổi: C4 Sketcher `POST /api/c4` (27/10/2026)

> Trạng thái: **chưa commit** · Client gọi: `cter-interview-cloak-client` (lệnh chat `/c4`)

## TL;DR: cần làm gì khi deploy

| Việc | Bắt buộc? | Chi tiết |
|---|---|---|
| Không làm gì | — | `/api/c4` dùng `CHAT_API_TOKEN` sẵn có; mọi biến `C4_*` đều có mặc định |
| Tuỳ chỉnh renderer / giới hạn | Tuỳ chọn | `C4_PLANTUML_SERVER_URL`, `C4_INCLUDE_BASE`, `C4_DEADLINE_MS`, `C4_CALL_TIMEOUT_MS`, `C4_MAX_ELEMENTS`, `C4_SHOW_LEGEND` — xem `docs/DEPLOYMENT-GUIDE.md` §4.3a |
| Upload rule thiết kế | Nên | File `.md` (luật vẽ C4, lưu ý chấm thi) vào vault → được RAG đưa cho mọi agent. Hiện index Pinecone đang trống (0 vector) |
| Outbound HTTPS | Có | Server cần gọi được `www.plantuml.com` (và `raw.githubusercontent.com` nếu không dùng `C4_INCLUDE_BASE=stdlib`) |

## Thay đổi

| # | Thay đổi | Vì sao |
|---|---|---|
| 1 | Module mới `src/modules/c4` (domain/application/infrastructure/presentation): `POST /api/c4 { provider, model?, description, levels?, fast? }` → mỗi cấp một PNG base64 + `.puml` + requirement đã phủ/thiếu + ghi chú | Lệnh `/c4` của client desktop; logic trước đó chạy ở client, không kiểm soát được RAG / system prompt / thời gian |
| 2 | Pipeline 2–3 lần gọi model bất kể số cấp: Architect (checklist + model chung + mọi diagram) → `validateDiagram` (coverage theo id requirement, tối giản: xoá element không phủ gì và không nối gì, luật skill c4-diagrams, đủ actor/hệ thống ngoài ở context+container, có mô tả) → render → Repair (một call cho mọi cấp lỗi, kể cả lỗi cú pháp PlantUML) → Critic (một call, xem tất cả ảnh) → render lại. Bản sửa chỉ được nhận nếu điểm validator không tệ hơn và render được | Mỗi call qua provider tốn vài chục giây + rate limit; gọi song song mỗi cấp một agent đã vượt 4.5 phút khi đo thật |
| 3 | RAG: truy vấn vault **một lần** mỗi request (đề bài + truy vấn cố định "C4 design rules"), tối đa 8 chunk, đưa vào system prompt C4 riêng (không persona chat, không CITATION_RULES) | Rule người dùng upload áp dụng cho mọi agent; citation rules bắt trả prose + References, phá JSON |
| 4 | `AIInvocationService.answerPrepared(request, prompt)` (tách từ `answer`, hành vi `answer` giữ nguyên) | C4 dùng chung route direct → OpenRouter, retry, fallback nhưng với system prompt riêng |
| 5 | `.puml` port từ `c4-plantuml-mcp-server` (cùng include/macro → ảnh giống repo), sửa: escape `"`, boundary lồng nhau, `Rel_U/D/L/R`, giữ `HIDE_STEREOTYPE()`, bỏ note UUID. Renderer: `GET {server}/png/{encoded}`, retry 3 lần, lỗi cú pháp đọc từ header `X-PlantUML-Diagram-Error` | "Sinh ảnh chuẩn theo repo" |
| 6 | Hạn cứng `C4_DEADLINE_MS` (mặc định 270 s), trần mỗi call `C4_CALL_TIMEOUT_MS`; Critic chỉ chạy trước 65% hạn | Client nhận kết quả < 5 phút; hết giờ vẫn trả ảnh tốt nhất |

## Biến môi trường mới

| Biến | Mặc định |
|---|---|
| `C4_PLANTUML_SERVER_URL` | `https://www.plantuml.com/plantuml` |
| `C4_INCLUDE_BASE` | `https://raw.githubusercontent.com/plantuml-stdlib/C4-PlantUML/master` (`stdlib` = bản trong PlantUML) |
| `C4_DEADLINE_MS` | `270000` (kẹp 60000–290000) |
| `C4_CALL_TIMEOUT_MS` | `150000` |
| `C4_MAX_ELEMENTS` | `12` (kẹp 4–30) |
| `C4_SHOW_LEGEND` | `false` |

## Kiểm thử

- `npm run typecheck`: 0 lỗi. `npx vitest run tests/unit`: 330 pass (30 test mới: `tests/unit/modules/c4/**`, `answerPrepared`).
- Chạy thật (local, Gemini `gemini-3.1-flash-lite` direct, plantuml.com, qua HTTP từ client C#): 4 cấp trong 32–44 s, mọi requirement được phủ.

---

# Thay đổi: Refactor clean architecture + OpenRouter fallback + trace cho đánh giá

> Ngày: 25/10/2026 · Nhánh: `refactor/clean-architecture` · Trạng thái: **chưa commit**
> Quy ước code mới: [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) · Repo đánh giá tách riêng: `../cter-rag-eval`

## TL;DR: cần làm gì khi deploy

| Việc | Bắt buộc? | Chi tiết |
|---|---|---|
| Không làm gì | — | Không đặt `OPENROUTER_API_KEY` thì hành vi gọi AI giữ như cũ (chỉ gọi provider trực tiếp) |
| Bật OpenRouter làm fallback | Tuỳ chọn | Đặt `OPENROUTER_API_KEY`, có thể chỉnh thêm `OPENROUTER_MODEL_<P>` / `OPENROUTER_FALLBACK_<P>`. Xem `docs/DEPLOYMENT-GUIDE.md` §4.3b |
| Xoá `AI_GATEWAY` nếu đã đặt | Nên | Biến này không còn được đọc |
| Kiểm tra env có giá trị lạ | **Có** | Giá trị sai kiểu giờ **dừng service lúc khởi động** (vd. `POLL_AUTOSTART=yes`, `EMBEDDING_PROVIDER=Gemini2`). Giá trị hợp lệ: boolean `true`/`false`, số nguyên, enum đúng chính tả |
| Commit thư mục `docs/` | Nên | `/docs/` không còn bị ignore, nên `GET /openapi.json` và `/docs` hoạt động sau deploy |
| Build | Có | `npm run build` dùng `tsconfig.build.json` (Dockerfile đã copy cả hai tsconfig) |

## 1. Tóm tắt

| # | Thay đổi | Vì sao |
|---|---|---|
| 1 | Toàn bộ `src/{ai,rag,canvas,orchestrator,extractor,state,utils,api}` + `types.ts` + `config.ts` chuyển vào `src/modules/*` (4 lớp đồng nhất) + `src/shared/*` + `src/bootstrap/*` | Cấu trúc đồng nhất giữa các module; mỗi module nhận config slice riêng nên sẵn sàng tách microservice |
| 1b | Mỗi layer có thư mục con `interfaces/ enums/ constants/ errors/ helpers/` (presentation thêm `dto/` + `mappers/`). File chính chỉ chứa class/hàm chính; interface chỉ nằm trong `interfaces/` hoặc `dto/` | Dễ tìm, cấu trúc giống nhau ở mọi module |
| 1c | `bootstrap/main.ts` chỉ còn hàm `main()`; đọc config tách ra `bootstrap/config/` (`loadConfig` + `readers/<slice>.reader.ts`), các bước khởi động nằm ở `bootstrap/startup/` | `main` đọc như một quy trình |
| 2 | Không còn `try/catch` trong domain/application: guard `if → throw` lỗi có kiểu (`DomainError`), fallback qua `attempt()`; router map lỗi sang HTTP status | Theo `rules/` (if-throw, lỗi có kiểu) |
| 2b | Controller chỉ parse request → gọi 1 method service → trả response. Logic chuyển xuống các service mới: `ChatService`, `PollingControlService`, `OpsService`, `RetrievalQueryService`. `VaultService` tự throw `NotFoundError` và tự lên lịch re-index sau upload | Controller không chứa business logic |
| 3 | Enum/hằng số thay chuỗi/số cứng: `AIProvider`, `ModelRoute`, `ProcessingStatus`, `ConversationReplyStatus`, `LogTag`, `HttpStatus`, … | Hết magic string/number |
| 4 | **OpenRouter là fallback của backend**: trước hết chạy chuỗi model trực tiếp (`DEFAULT_MODEL_<P>` → `MODEL_FALLBACK_<P>`). Khi cả chuỗi lỗi (kể cả lỗi FATAL như hết credit), hoặc provider không có key trực tiếp, mới gọi `OPENROUTER_MODEL_<P>` (OpenRouter tự fallback server-side qua `OPENROUTER_FALLBACK_<P>`). Client không thấy và không chọn được route; model client gửi phải nằm trong danh sách direct. `attempts` cộng dồn cả hai route; log ghi route đã trả lời. 402 = FATAL, lỗi trong body HTTP 200 / `choices` rỗng được retry | Tăng độ sẵn sàng mà không đổi hành vi khi provider trực tiếp còn chạy |
| 5 | **Agent có fallback OpenRouter**: thử OpenAI Responses (direct) trước, sau đó tool calling qua Chat Completions của OpenRouter với `OPENROUTER_MODEL_<P>` (chỉ model có `tools`, kiểm tra qua `GET /models`) | Agent chạy được cho claude/gemini/grok khi có OpenRouter |
| 6 | `POST /api/chat` nhận `includeTrace: true`, trả về `trace.contexts` + `trace.agent` (steps, sources, tokens); thêm endpoint `POST /api/retrieve` | Repo `cter-rag-eval` (Python + Ragas) đánh giá qua HTTP |
| 7 | `tsconfig.json` (typecheck cả `tests/`, ES2022) + `tsconfig.build.json` (chỉ `src`); sửa 20 lỗi type trong test/e2e (`AppConfig` thiếu `rerank`, `.at()`, mock) | Trước đây IDE báo đỏ nhưng `tsc` bỏ qua test |
| 8 | Test tách ra `tests/{unit,e2e,load,support}` | Theo yêu cầu |
| 8b | **Thêm 27/10: chat nhớ ngữ cảnh hội thoại.** `POST /api/chat` nhận `history: [{ role: "user"\|"assistant", text }]` (cũ → mới). Server chuẩn hoá (`normalizeHistory`: bỏ lượt rỗng, gộp lượt cùng role, bắt đầu bằng `user`, kết thúc bằng `assistant`, giữ tối đa 20 lượt / 30k ký tự, mỗi lượt cắt ở 6k), rồi đưa thành message thật trước câu hỏi hiện tại cho mọi adapter (Claude, OpenAI Responses/Chat Completions, Gemini, Grok, OpenRouter) và cả phiên agent. RAG tìm theo câu hỏi trước + câu hỏi hiện tại để câu hỏi nối tiếp vẫn ra đúng tài liệu. Client InterviewCloak gửi các cặp hỏi/đáp đã trả lời thành công (bỏ lượt lỗi, không gửi lại ảnh) | Trước đây mỗi request độc lập nên model không biết câu hỏi trước |
| 9 | Dọn: xoá `eval/` (chuyển sang `cter-rag-eval`), `AGENTS.md` (trùng `CLAUDE.md`), DOCX renderer + `latexMath` + dependency `docx` (code chết từ khi chuyển sang PDF), email `notifyPolling*` không ai gọi, `scripts/test-render-docx.ts` hỏng, vài biến chết; `ARCHITECTURE.md`/`AGENTIC-QNA.md` chuyển vào `docs/` | Bỏ file rác |

## 2. Biến môi trường mới / thay đổi

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `AI_GATEWAY` | **bỏ** | Không còn đọc. OpenRouter tự bật khi có key |
| `OPENROUTER_API_KEY` | — | Có giá trị thì bật route fallback OpenRouter (nằm cuối `.env`) |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | |
| `OPENROUTER_APP_URL`, `OPENROUTER_APP_TITLE` | — | Header attribution |
| `OPENROUTER_MODEL_{CLAUDE,GEMINI,GROK,OPENAI}` | `anthropic/claude-sonnet-4.5`, `google/gemini-2.5-flash`, `x-ai/grok-4.7`, `openai/gpt-5` | Model OpenRouter dùng khi chuỗi direct của provider đó lỗi |
| `OPENROUTER_FALLBACK_{CLAUDE,GEMINI,GROK,OPENAI}` | — | Fallback server-side của OpenRouter, phẩy ngăn cách |
| `OPENROUTER_PROVIDER_SORT` | — | `price` \| `throughput` \| `latency` |
| `OPENROUTER_ALLOW_FALLBACKS` | `true` | |
| `OPENROUTER_MAX_TOKENS` | `8192` | **Thêm 26/10:** `max_tokens` cho mọi request OpenRouter (single-shot + agent). Trước đó không gửi → OpenRouter giữ credit cho 64k token và trả 402 dù câu hỏi ngắn |
| `DEFAULT_MODEL_GEMINI` | **đổi** `gemini-2.0-flash` → `gemini-3.5-flash` | Chỉ ảnh hưởng khi không đặt biến (2.0 đã bị tắt) |
| Mọi biến số/boolean/enum | — | **Đổi hành vi:** giá trị sai kiểu gây lỗi khởi động thay vì âm thầm dùng mặc định |

## 3. API

- `POST /api/chat` body thêm `includeTrace` (boolean); response thêm `trace` khi bật. Thêm `history` (tuỳ chọn, tối đa 200 phần tử; sai shape → 400). Không có biến môi trường mới; giới hạn history là hằng số trong `src/modules/ai/domain/constants/conversation.constants.ts`. Client cũ không gửi `history` vẫn chạy như trước. `GET /api/chat/status` không đổi shape (`models` = danh sách model direct client được chọn).
- `POST /api/retrieve` `{ query, topK?, rerank? }` → `{ chunks }` (Bearer `CHAT_API_TOKEN`; trả 503 khi chưa có token/Pinecone).
- `GET /api/ai-usage`: `providers` = chuỗi model thực tế sẽ thử, phần tử cuối `openrouter:<model>` khi bật fallback.
- Mọi route khác giữ nguyên shape. Đặc tả: `docs/openapi.json`.

## 4. Kiểm thử

- `npm run typecheck`: 0 lỗi (src + tests + scripts).
- `npm test`: 39 file / 327 test pass (thêm test chat history, fallback direct → OpenRouter, OpenRouter adapter, Chat Completions tool model, model catalog, `includeTrace`). `npm run test:load`: 3/3. `npm run build` OK.
- Smoke test bản build (chỉ có `OPENROUTER_API_KEY` giả, không có key direct): `/health`, `/api/chat/status`, 401 khi thiếu token, 400 khi provider sai, `/api/retrieve` trả 503, 404. `POST /api/chat` claude **đã đi tới OpenRouter thật** và nhận 401 (key giả) → 502, xác nhận đúng route fallback.
- 26/10: smoke với key OpenRouter thật trên local: fallback direct → OpenRouter đúng route (claude direct 401 → OpenRouter); gemini `mode: "agent"` chạy qua OpenRouter OK. Claude/grok qua OpenRouter trả 402 do tài khoản OpenRouter **0 credit** — cần nạp credit. OpenRouter từ chối (`400`) mảng `models` > 3 phần tử → `buildRoutingFields` tự cắt còn model chính + 2 fallback đầu. Default `OPENROUTER_MODEL_GROK` đổi `x-ai/grok-4-fast` → `x-ai/grok-4.7` (id cũ không còn trên OpenRouter).

---

# Thay đổi: Chat API trực tiếp cho client desktop (`/api/chat`)

> Ngày: 24/10/2026 · Trạng thái: **chưa commit** · Client đi kèm: `cter-interview-cloak-client` (kênh chatbot "API server")

## TL;DR — cần làm gì khi deploy

| Việc | Bắt buộc? | Chi tiết |
|---|---|---|
| Thêm `CHAT_API_TOKEN` trên Render (chuỗi ngẫu nhiên, **khác** `ADMIN_TOKEN`) | **Có, nếu client dùng kênh "API server"** | Không đặt → `/api/chat` trả **503** (fail closed — endpoint tiêu tiền AI). Kênh Canvas không bị ảnh hưởng |
| Đưa URL Render + `CHAT_API_TOKEN` cho người dùng client | Có | Client lưu thành profile trong Cài đặt › Chatbot, đổi nhanh ở tab Chat |

## 1. Tóm tắt

| # | Thay đổi | Vì sao |
|---|---|---|
| 1 | Module mới `src/modules/chat`: `POST /api/chat` trả lời đồng bộ, `GET /api/chat/status` kiểm tra kết nối | Client desktop muốn chat thẳng với server (Render) thay vì đăng `[CFH:REQUEST]` vào Canvas rồi chờ poll (15–60 s) |
| 2 | Dùng chung `Answerer` với conversation poller | Cùng RAG, fallback model, agent mode opt-in (`mode: "agent"`), cùng luật kiểm tra provider/model như `[CFH:REQUEST]` |
| 3 | Biến mới `CHAT_API_TOKEN` (Bearer riêng) | Không phải đưa `ADMIN_TOKEN` (xoá được vault) cho client |
| 4 | `src/shared/http/body.ts` (`readJsonBody`, giới hạn 20 MB), thêm HTTP 413/502/503 | Ảnh chụp màn hình gửi base64 trong JSON |

## 2. API

`POST /api/chat` — header `Authorization: Bearer <CHAT_API_TOKEN>`

```json
{ "provider": "openai", "model": "gpt-6-astra", "mode": "agent", "question": "…",
  "images": [{ "mimeType": "image/png", "data": "<base64 hoặc data URL>" }] }
```

Trả về `{ text, provider, model, requestedMode, mode, fallbackReason, attempts, durationMs }`.
Lỗi: 400 body sai · 401 sai token · 413 quá 20 MB · 502 mọi model lỗi · 503 chưa đặt `CHAT_API_TOKEN`.
Không ghi gì lên Canvas hay `data/processed.json`. Đặc tả đầy đủ: `docs/openapi.json` (`/docs`).

## 3. Kiểm thử

- `src/modules/chat/presentation/chat.routes.test.ts` (14 test): auth, 503 khi tắt, validate body, ảnh data URL/base64, agent fallback, 502.
- `npm test`: 348 pass / 6 skip. Contract test chéo repo: CLI `tests/ProtocolTests` của client (`chat-status`, `chat-ask`) gọi router thật.

---

# Thay đổi: Reranker + Agent bắt buộc tra vault + Load test

> Ngày: 09–10/10/2026 · Nhánh: `module-refactor` · Trạng thái: **chưa commit**
> Số liệu đo trước/sau: [`eval/METRICS-BEFORE-AFTER.md`](eval/METRICS-BEFORE-AFTER.md)

## TL;DR — cần làm gì khi deploy

| Việc | Bắt buộc? | Chi tiết |
|---|---|---|
| Thêm `RERANK_PROVIDER=pinecone` trên Render | **Có, nếu muốn bật reranker** | Không đặt → giữ hành vi cũ (chỉ cosine). Xem [mục 3](#3-biến-môi-trường-mới--thay-đổi) |
| Kiểm tra gói Pinecone có quota rerank | Có, trước khi bật | Mỗi câu hỏi = 1 request rerank (agent: 1 request mỗi lần `search_vault`) |
| `AGENT_MIN_TOOL_CALLS` | Không (mặc định `1`) | **Đổi hành vi mặc định**: agent luôn tra vault ít nhất 1 lần |
| `POLL_AUTOSTART` | Không (mặc định `true`) | Đã có từ commit `0a39a3c`; production đang chạy theo mặc định này |
| Đổi mật khẩu Neon (`DATABASE_URL`) | **Nên làm ngay** | Connection string bị in ra log của phiên làm việc ngày 09/10 |

## 1. Tóm tắt

| # | Thay đổi | Vì sao | Kết quả đo |
|---|---|---|---|
| 1 | **Reranker** (module mới `src/modules/rerank`): Pinecone lấy 40 ứng viên → cross-encoder `bge-reranker-v2-m3` → giữ 8 | Hit@10 = 100% nhưng Hit@1 chỉ 69,7%: tài liệu đúng có trong kết quả nhưng xếp sai thứ tự | Hit@1 69,7% → **90,9%**, MRR 0,802 → **0,947** |
| 2 | **Agent bắt buộc tra vault** (`AGENT_MIN_TOOL_CALLS`, `tool_choice: required`) | Eval production: 35/37 câu agent trả lời **không gọi tool nào** (tự trả lời từ trí nhớ) | Load test: 0 → 1 tool call/câu, 0% → 100% có nguồn (khi rerank không lỗi) |
| 3 | **Fix rò timer** trong `withTimeout` | Mỗi lần gọi AI để lại 1 timer sống tới hết timeout (120 s) | 1 000 lần gọi: 1 000 → **0** timer còn sống |
| 4 | **Tắt retry ngầm của SDK Pinecone** cho rerank | SDK tự retry 5xx tới 3 lần (backoff ≤ 20 s), nhân tải khi Pinecone quá tải | p95 retrieval khi có lỗi: 396 ms → **146 ms** |
| 5 | **Fix parser citation** trong eval | Tên file có dấu cách bị cắt (`Chapter 1 - Testing Fundamentals.md` → `fundamentals.md`) | Citation recall single-shot: 15,2% (sai) → **95,5%** (đúng) |
| 6 | **Load test** (`npm run test:load`) | Yêu cầu kiểm chứng ổn định dưới tải | 5 kịch bản, 0 lỗi, 0 mất/trùng câu trả lời |
| 7 | **Fix cấu hình vitest** | Khoá `"vitest"` trong `package.json` không được vitest đọc → `npm test` chạy cả load test | Cấu hình chuyển sang `vitest.config.ts` |
| 8 | **Golden set production** + `eval:rag --rerank` | Golden set mẫu là QNX, production là môn Software Testing + ISTQB | 37 câu (33 trả lời được, 4 ngoài phạm vi) |

## 2. Chi tiết theo phần

### 2.1 Reranker

```text
Câu hỏi ─► Pinecone top 40 (cosine) ─► chia chunk dài thành ≤ 3 cửa sổ chồng 20% ─► bge-reranker-v2-m3
        ─► điểm chunk = điểm cửa sổ cao nhất ─► top 8 vào prompt (agent: top 10, hiển thị 5)
             │ lỗi / quá RERANK_TIMEOUT_MS
             └──► thứ tự cosine cũ, RAG_TOP_K chunk (hành vi trước đây)
```

| File | Vai trò |
|---|---|
| `src/modules/rerank/domain/*` | Enum (`RerankProvider`, `RerankModel`), `RerankConfig`, port `Reranker` / `ChunkRetriever`, dựng văn bản rerank (breadcrumb + cửa sổ) |
| `src/modules/rerank/application/rerankingRetriever.service.ts` | Decorator bọc retriever: rerank, max-pool theo cửa sổ, fallback; `fuseWithVectorOrder` (RRF — chỉ dùng trong eval) |
| `src/modules/rerank/infrastructure/pineconeReranker.ts` | Adapter Pinecone Inference, `maxRetries: 0` |
| `src/modules/rerank/index.ts` | `createRerankModule(config, deps)` → `{ enabled, candidateCount, wrap }` |
| `src/index.ts` | Single-shot: `RAGRetriever(topK = 40)` → `ranking.wrap(…, topN 8, fallback RAG_TOP_K)` |
| `src/modules/agent/infrastructure/ragVaultSearcher.ts` | Agent `search_vault` cũng đi qua reranker |
| `src/modules/ai/application/promptPreparer.ts` | `RagRefs.retriever` đổi kiểu sang interface `ChunkRetriever` |
| `src/types.ts` | `CitedChunk.rerankScore?`, `AppConfig.rerank` |

Quyết định thiết kế (đều dựa trên số đo, xem tài liệu metrics):

- **Chia cửa sổ thay vì cắt 1 đoạn**: bản đầu chỉ chấm 1 500 ký tự đầu mỗi chunk → Hit@8 *giảm* từ 100% xuống 90,9%. Chia ≤ 3 cửa sổ → Hit@8 = 100%.
- **Không dùng fusion RRF trong production**: RRF (Hit@1 81,8%) kém rerank thuần (90,9%) trên golden set.
- **Reranker là tối ưu hoá, không phải phụ thuộc**: mọi lỗi (429, 5xx, timeout, kết quả rỗng) → fallback về thứ tự cosine, không bao giờ làm hỏng câu trả lời.

### 2.2 Agent bắt buộc tra vault

| File | Thay đổi |
|---|---|
| `agent.enums.ts` | Enum `ToolChoice { AUTO, REQUIRED, NONE }` |
| `agentBudget.ts` | `minToolCalls` (mặc định 1) |
| `toolCallingModel.port.ts` | `TurnOptions { allowTools, requireTool? }` |
| `agentRunner.service.ts` | `requireTool = còn ngân sách && steps < minToolCalls` |
| `openaiResponsesToolModel.ts` | `tool_choice`: `none` (hết ngân sách) > `required` (chưa đủ tool) > `auto` |
| `agentPrompt.ts` | Prompt: "always start with `search_vault`" |
| `agent/index.ts` | Kẹp `0 ≤ minToolCalls ≤ maxToolCalls` |

### 2.3 Sửa lỗi

| Lỗi | File | Ảnh hưởng trước khi sửa |
|---|---|---|
| `withTimeout` không `clearTimeout` | `src/utils/withTimeout.ts` | Mọi lời gọi AI/rerank để lại timer sống tới hết hạn → tích tụ dưới tải |
| SDK Pinecone retry 5xx ngầm | `pineconeReranker.ts` | 1 lỗi → tới 4 request, latency đuôi tăng |
| Parser citation cắt tên file có dấu cách | `eval/answers/domain/answerMetrics.ts` | Metric citation của eval sai (~0%) |
| `package.json#vitest` không có hiệu lực | `vitest.config.ts` (mới) | `npm test` vô tình chạy load test song song → fail ngẫu nhiên |

### 2.4 Eval & test

| Thêm / sửa | Mô tả |
|---|---|
| `eval/rag/golden.jsonl` | Golden set production (37 câu, 23 file Software Testing; câu ISTQB chưa có vì thiếu bản local) |
| `eval:rag --rerank [--candidates N] [--rerank-model M]` | So sánh vector / rerank / RRF trên cùng ứng viên, xuất `*-comparison.md` |
| `eval:answers` | Đọc `RERANK_*`, `AGENT_MIN_TOOL_CALLS` từ `.env.eval`; ghi cấu hình vào `settings` của run |
| `load/` + `vitest.load.config.ts` | L1 retrieval (1 200 req), L1 timer, L2 agent trước/sau (100 + 300), L3 soak chat (120 request) |
| Unit test mới | `rerank.test.ts`, `pineconeReranker.test.ts` (SDK thật + fake server), `withTimeout.test.ts`, `rerankComparison.test.ts`, test `requireTool`, test parser citation |

Kết quả: **`npm test` 329 pass / 6 skip / 0 fail · `npm run test:load` 5/5 pass · `npm run build` OK.**

## 3. Biến môi trường mới / thay đổi

| Biến | Mặc định | Production hiện tại | Khuyến nghị | Ghi chú |
|---|---|---|---|---|
| `RERANK_PROVIDER` | `none` | *chưa có* → `none` | **`pinecone`** | `none` = hành vi cũ. Giá trị lạ cũng = `none` |
| `RERANK_MODEL` | `bge-reranker-v2-m3` | *chưa có* | giữ mặc định | Đa ngôn ngữ (vault tiếng Việt). Khác: `cohere-rerank-3.5`, `pinecone-rerank-v0` |
| `RERANK_CANDIDATES` | `40` | *chưa có* | `40` | Pinecone top-k khi bật rerank (thay `RAG_TOP_K` làm top-k truy vấn) |
| `RERANK_TOP_N` | `8` | *chưa có* | `8` | Số chunk vào prompt single-shot (Hit@8 = 100%) |
| `RERANK_TIMEOUT_MS` | `5000` | *chưa có* | `5000` | Đo thực tế: p95 ≈ 1,6 s, max ≈ 2,7 s |
| `AGENT_MIN_TOOL_CALLS` | `1` | *chưa có* → `1` | `1` | `0` = để model tự quyết (hành vi cũ) |
| `AGENT_MAX_TOOL_CALLS` | `6` | *chưa có* → `6` | `6` | Có từ đợt agent |
| `AGENT_MAX_DURATION_MS` | `180000` | *chưa có* → `180000` | `180000` | Có từ đợt agent |
| `POLL_AUTOSTART` | `true` | *chưa có* → `true` | `true` | Có từ đợt polling: khởi động xong là poll ngay |
| `RAG_TOP_K` | `6` | `20` | `20` | **Ý nghĩa đổi khi bật rerank**: chỉ còn là số chunk dùng khi rerank lỗi |

`PINECONE_API_KEY` dùng chung cho cả vector search lẫn rerank — không cần key mới.

## 4. Rollout & rollback

1. Deploy code (mặc định `RERANK_PROVIDER=none` → không đổi hành vi retrieval; agent đổi sang luôn tra vault).
2. Kiểm tra log khởi động có `Config loaded …`, không lỗi.
3. Đặt `RERANK_PROVIDER=pinecone` → restart. Log phải có `[rerank] enabled — bge-reranker-v2-m3, 40 candidates → top 8`.
4. Theo dõi log mỗi câu hỏi: `[rerank] single-shot — 40→8 in 1061ms (top1 0.909 …)`. Nếu thấy nhiều `[rerank] … failed (…) — using vector order` → kiểm tra quota/plan Pinecone.
5. **Rollback**: đặt `RERANK_PROVIDER=none` (không cần deploy lại code) · agent: `AGENT_MIN_TOOL_CALLS=0`.

## 5. Kiểm chứng

```bash
npm test                 # unit + e2e (329 pass)
npm run test:load        # 5 kịch bản tải, ~20 s, ghi load/runs/latest.json
npm run eval:rag -- --rerank --label check        # production, chỉ đọc, 37 request rerank
npm run eval:answers -- --yes --baseline latest   # production, tốn phí model
```
