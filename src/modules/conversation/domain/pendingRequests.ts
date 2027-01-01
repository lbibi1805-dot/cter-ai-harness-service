import { ConversationReplyStatus, ConversationSettingKey } from './enums/conversation.enums';
import {
  isRequestMessage,
  parseReplyMessage,
  parseRequest,
  parseSettingMessageValue,
} from './conversationMessage';
import { ConversationMessage, ParsedReply } from './interfaces/conversationMessage.interface';
import { CanvasHistoryTurn, PendingConversationRequest, ConversationSettings } from './interfaces/pendingRequests.interface';
import { byCreatedAtAsc } from './helpers/pendingRequests.helper';

/** Key in the processing state; stable across polls (never derived from the message body). */
export function buildConvStateKey(accountIndex: number, conversationId: number, messageId: number): string {
  return `conv-${accountIndex}-${conversationId}-${messageId}`;
}

/**
 * Pairs REQUEST messages with REPLY messages, mirroring `deriveRequestStatuses` in `extension/lib/messageFormat.js`:
 * a REPLY with `request_id` answers that REQUEST; a REPLY without id answers the oldest unanswered REQUEST (legacy
 * FIFO). `sorted` must be oldest first. Returns request id → its reply.
 */
function matchReplies(sorted: ConversationMessage[]): Map<string, ParsedReply> {
  const answered = new Map<string, ParsedReply>();
  const legacyQueue: string[] = [];
  for (const message of sorted) {
    if (isRequestMessage(message.body)) {
      legacyQueue.push(String(message.id));
      continue;
    }
    const reply = parseReplyMessage(message.body);
    if (!reply) continue;
    if (reply.requestId !== null) {
      answered.set(String(reply.requestId), reply);
      const queued = legacyQueue.indexOf(String(reply.requestId));
      if (queued !== -1) legacyQueue.splice(queued, 1);
      continue;
    }
    const oldest = legacyQueue.shift();
    if (oldest !== undefined) answered.set(oldest, reply);
  }
  return answered;
}

/** Unanswered REQUEST messages, oldest first (see `matchReplies` for the pairing rule). */
export function findPendingRequests(messages: ConversationMessage[]): PendingConversationRequest[] {
  const sorted = [...messages].sort(byCreatedAtAsc);
  const answered = matchReplies(sorted);
  return sorted
    .filter((message) => isRequestMessage(message.body) && !answered.has(String(message.id)))
    .map((message) => {
      const parsed = parseRequest(message.body);
      return {
        message,
        provider: parsed.provider,
        model: parsed.model,
        question: parsed.question,
        valid: parsed.valid,
        invalidReason: parsed.error,
        mode: parsed.mode,
        ...(parsed.task ? { task: parsed.task } : {}),
        ...(parsed.skill ? { skill: parsed.skill } : {}),
      };
    });
}

/**
 * The answered question/reply pairs posted before `requestId` (status `done` only — errors are not context), oldest
 * first, as history turns: the seed of a Canvas conversation's FIRST server-side turn (context v2 — 08). Later turns
 * read the server-side memory instead.
 */
export function answeredTurnsBefore(messages: ConversationMessage[], requestId: number): CanvasHistoryTurn[] {
  const sorted = [...messages].sort(byCreatedAtAsc);
  const answered = matchReplies(sorted);
  const current = sorted.findIndex((m) => m.id === requestId);
  const before = current === -1 ? sorted : sorted.slice(0, current);
  return before.flatMap((message): CanvasHistoryTurn[] => {
    if (!isRequestMessage(message.body)) return [];
    const reply = answered.get(String(message.id));
    const parsed = parseRequest(message.body);
    if (!reply || reply.status !== ConversationReplyStatus.DONE || !parsed.question.trim() || !reply.content.trim()) return [];
    return [{ question: parsed.question, answer: reply.content }];
  });
}

/**
 * Reverse-scans the settings conversation for the newest
 * `[CFH:SETTING:active_conversation_id]` value. The newest message may be a
 * `system_prompt` setting, so the last message alone is not sufficient.
 */
export function readSettingsFromMessages(messages: ConversationMessage[]): ConversationSettings {
  let activeConversationId: number | null = null;
  let sawSystemPrompt = false;
  for (let i = messages.length - 1; i >= 0 && (activeConversationId === null || !sawSystemPrompt); i--) {
    const body = messages[i].body;
    if (activeConversationId === null) {
      const id = Number(parseSettingMessageValue(body, ConversationSettingKey.ACTIVE_CONVERSATION_ID) ?? Number.NaN);
      if (Number.isFinite(id) && id > 0) activeConversationId = id;
    }
    if (parseSettingMessageValue(body, ConversationSettingKey.SYSTEM_PROMPT) !== null) sawSystemPrompt = true;
  }
  return { activeConversationId, sawSystemPrompt };
}
