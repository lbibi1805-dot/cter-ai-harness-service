import { MessageRole, type StoredMessage } from '../../conversation-store';
import { turnOf } from './artifactMetadata';
import type { ReplyChainResult } from './interfaces/replyChain.interface';

/**
 * Reply chain (03 §3) over the messages known so far (pure — the caller loads what `missingId` names and runs it
 * again): the turn of the target message, then the turn its user message replied to, and so on, until the chain
 * ends, loops, or reaches `maxDepth` turns. Both messages of each turn are kept; the result is oldest first.
 */
export function buildReplyChain(pool: readonly StoredMessage[], targetId: string, maxDepth: number): ReplyChainResult {
  const byId = new Map(pool.map((m) => [m.id, m]));
  const byTurn = new Map<number, StoredMessage[]>();
  for (const m of pool) {
    const turn = turnOf(m.seq)!;
    byTurn.set(turn, [...(byTurn.get(turn) ?? []), m]);
  }
  const chain = new Map<string, StoredMessage>();
  const visitedTurns = new Set<number>();
  let next: string | undefined | null = targetId;
  let depth = 0;
  let cycle = false;
  let missingId: string | null = null;

  while (next && depth < maxDepth) {
    const message = byId.get(next);
    if (!message) {
      missingId = next;
      break;
    }
    const turn = turnOf(message.seq)!;
    if (visitedTurns.has(turn)) {
      cycle = true;
      break;
    }
    visitedTurns.add(turn);
    depth++;
    const turnMessages = byTurn.get(turn) ?? [message];
    for (const m of turnMessages) chain.set(m.id, m);
    next = turnMessages.find((m) => m.role === MessageRole.USER)?.replyToMessageId ?? null;
  }
  return { messages: [...chain.values()].sort((a, b) => a.seq - b.seq), depth, missingId, cycle };
}
