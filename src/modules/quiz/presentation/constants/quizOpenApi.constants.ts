import { MAX_QUIZ_IMAGES, MAX_QUIZ_QUESTION_CHARS, QUIZ_IMAGE_MIME_TYPES, QUIZ_TRACE_ON_VALUES } from './quiz.constants';
import { QuizApiPath, QuizHeader, QuizQueryParam } from '../enums/quiz.enums';

const QUIZ_TAG = ['Quiz'];
const CHAT_AUTH = [{ bearerAuth: [] }];
const ANSWER_PAIR = {
  type: 'object',
  required: ['question_index', 'answers'],
  properties: {
    question_index: { type: 'string', example: '1', description: 'Số câu in trên ảnh ("Question 1" → "1")' },
    answers: { oneOf: [{ type: 'string', example: 'A' }, { type: 'array', items: { type: 'string' }, example: ['A', 'C'] }] },
  },
};
const HEADERS = {
  [QuizHeader.SKIPPED]: { description: 'Số câu bị bỏ (chưa đủ / không có đáp án hợp lệ)', schema: { type: 'integer' } },
  [QuizHeader.MODE]: { description: 'agent | single-shot', schema: { type: 'string' } },
};

/** Quiz paths merged into the served spec (`GET /api/openapi.json`) while `docs/openapi.json` does not describe them. */
export const QUIZ_OPENAPI_PATHS: Readonly<Record<string, Record<string, unknown>>> = {
  [QuizApiPath.ANSWER]: {
    post: {
      tags: QUIZ_TAG,
      summary: 'Quiz Answer Agent: ảnh quiz → kiểm tra câu đủ → agentic RAG → { question_index, answers }. Cần CHAT_API_TOKEN.',
      description: 'Câu chụp chưa đủ (thiếu số câu / đề / option, bị cắt, mờ) bị bỏ, không có trong body. 1 câu → object ở root; nhiều câu → mảng. Ảnh captures: 1 GET R2 / ảnh, không ghi gì.',
      security: CHAT_AUTH,
      parameters: [{
        name: QuizQueryParam.TRACE, in: 'query', required: false, schema: { type: 'string', enum: QUIZ_TRACE_ON_VALUES },
        description: 'Bật trace từng bước (chỉ ADMIN_TOKEN). Body thành { result: <body 200/422 như thường>, trace: { total_ms, read, gate, answer, check } }, status giữ nguyên.',
      }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                images: {
                  type: 'array', maxItems: MAX_QUIZ_IMAGES,
                  items: { type: 'object', required: ['data', 'mimeType'], properties: { data: { type: 'string', description: 'base64, không kèm prefix data:' }, mimeType: { type: 'string', enum: QUIZ_IMAGE_MIME_TYPES } } },
                },
                captures: {
                  type: 'array', maxItems: MAX_QUIZ_IMAGES,
                  items: { type: 'object', required: ['folder', 'index', 'name'], properties: { folder: { type: 'string' }, index: { type: 'integer' }, name: { type: 'string' } } },
                },
                question: { type: 'string', maxLength: MAX_QUIZ_QUESTION_CHARS, description: 'Ngữ cảnh / môn học (tuỳ chọn)' },
              },
            },
          },
        },
      },
      responses: {
        200: { description: 'Đáp án các câu đủ', headers: HEADERS, content: { 'application/json': { schema: { oneOf: [ANSWER_PAIR, { type: 'array', items: ANSWER_PAIR }] } } } },
        400: { description: 'Body sai (không có ảnh, quá nhiều ảnh, mime / base64 / captures sai)' },
        401: { description: 'Thiếu hoặc sai CHAT_API_TOKEN' },
        403: { description: '?trace=1 mà token không phải ADMIN_TOKEN (hoặc server chưa đặt ADMIN_TOKEN)' },
        404: { description: 'captures trỏ tới ảnh không tồn tại' },
        413: { description: 'Body / ảnh quá lớn' },
        422: {
          description: 'Mọi câu đều chưa đủ hoặc không có đáp án',
          headers: HEADERS,
          content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string', example: 'incomplete_question' }, skipped: { type: 'array', items: { type: 'object', properties: { question_index: { type: 'string', nullable: true }, reasons: { type: 'array', items: { type: 'string' } } } } } } } } },
        },
        502: { description: 'Model lỗi hoặc bước đọc ảnh không trả JSON' },
        503: { description: 'CHAT_API_TOKEN chưa đặt; AI chưa cấu hình; hoặc có captures mà module capture tắt' },
      },
    },
  },
  [QuizApiPath.AUTO_RESULTS]: {
    get: {
      tags: QUIZ_TAG,
      summary: 'Quiz auto-answer results (RAM ring + R2 quiz-auto/). Chỉ ADMIN_TOKEN.',
      description: 'Trả record mới nhất khi không có `after`; có `after=<seq>` thì trả record có `seq > after` theo thứ tự tăng dần. Record đổi trạng thái được cấp `seq` mới nên client upsert theo `id`. Khi QUIZ_AUTO_ENABLED=0 vẫn trả 200 với enabled=false và danh sách rỗng.',
      security: CHAT_AUTH,
      parameters: [
        { name: QuizQueryParam.AFTER, in: 'query', required: false, schema: { type: 'integer', minimum: 0 }, description: 'Chỉ lấy record có seq > after (cursor lần poll trước)' },
        { name: QuizQueryParam.LIMIT, in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        { name: QuizQueryParam.FOLDER, in: 'query', required: false, schema: { type: 'string' }, description: 'Lọc theo folder capture' },
        { name: QuizQueryParam.STATUS, in: 'query', required: false, schema: { type: 'string', enum: ['queued', 'running', 'answered', 'incomplete', 'failed'] } },
      ],
      responses: {
        200: { description: '{ enabled, results, cursor, hasMore, stats }', content: { 'application/json': { schema: { type: 'object' } } } },
        400: { description: 'Query sai (after/limit không phải số, status lạ)' },
        401: { description: 'Thiếu hoặc sai token' },
        403: { description: 'Token không phải ADMIN_TOKEN (hoặc server chưa đặt ADMIN_TOKEN)' },
      },
    },
  },
  [`${QuizApiPath.AUTO_RESULTS}/{id}`]: {
    get: {
      tags: QUIZ_TAG,
      summary: 'Chi tiết một record auto-answer; ?trace=1 kèm trace 4 bước (ADMIN_TOKEN).',
      security: CHAT_AUTH,
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: QuizQueryParam.TRACE, in: 'query', required: false, schema: { type: 'string', enum: QUIZ_TRACE_ON_VALUES }, description: 'Kèm trace (đọc RAM hoặc R2 quiz-auto/traces/{id}.json)' },
      ],
      responses: {
        200: { description: '{ result } hoặc { result, trace } khi ?trace=1', content: { 'application/json': { schema: { type: 'object' } } } },
        401: { description: 'Thiếu hoặc sai token' },
        403: { description: 'Token không phải ADMIN_TOKEN' },
        404: { description: 'Không có record với id này' },
      },
    },
  },
  [`${QuizApiPath.AUTO_RESULTS}/{id}/retry`]: {
    post: {
      tags: QUIZ_TAG,
      summary: 'Chạy lại một record (tạo record queued mới cho cùng capture; ADMIN_TOKEN).',
      security: CHAT_AUTH,
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: {
        200: { description: '{ result: <record queued mới> }', content: { 'application/json': { schema: { type: 'object' } } } },
        401: { description: 'Thiếu hoặc sai token' },
        403: { description: 'Token không phải ADMIN_TOKEN' },
        404: { description: 'Không có record với id này' },
        409: { description: 'Ảnh của record đã bị xoá (imageDeleted=true)' },
        503: { description: 'QUIZ_AUTO_ENABLED=0' },
      },
    },
  },
};
