import { createHash } from 'crypto';
import type { AnswerResult } from '../../../agent/domain';
import type { ChatTurnOutcome } from '../../../chat';
import { CANVAS_CONVERSATION_KEY, CANVAS_CONVERSATION_NAMESPACE } from '../constants/canvasContext.constants';

/** RFC 4122 UUID v5 (SHA-1, name-based): the same Canvas conversation always maps to the same server conversation. */
export function canvasConversationUuid(accountIndex: number, conversationId: number): string {
  const namespace = Buffer.from(CANVAS_CONVERSATION_NAMESPACE.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(namespace).update(CANVAS_CONVERSATION_KEY(accountIndex, conversationId)).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** What `finish` records for a Canvas answer (same fields as the chat API turn). */
export function toTurnOutcome(answer: AnswerResult, provider: string, durationMs: number): ChatTurnOutcome {
  return {
    text: answer.text,
    provider,
    model: answer.model,
    mode: answer.mode ?? '',
    durationMs,
    sources: answer.contexts ?? [],
    ...(answer.timings?.inputTokens !== undefined ? { tokensIn: answer.timings.inputTokens } : {}),
    ...(answer.timings?.outputTokens !== undefined ? { tokensOut: answer.timings.outputTokens } : {}),
    ...(answer.timings?.cachedTokens !== undefined ? { tokensCached: answer.timings.cachedTokens } : {}),
  };
}
