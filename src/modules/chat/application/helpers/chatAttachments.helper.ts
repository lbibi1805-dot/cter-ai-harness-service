import { MessageAttachmentKind, type MessageAttachment } from '../../../conversation-store';
import type { DatasetSummary } from '../../../dataset';

/**
 * Data files sent with THIS question, for the user message row (migration 012, display only).
 * `prepared` also holds the conversation's earlier datasets (hold context): only ids the request named are kept,
 * in request order. An id the store no longer knows is skipped (the chip is cosmetic, never an error).
 */
export function datasetAttachments(requestedIds: readonly string[] | undefined, prepared: readonly DatasetSummary[] | undefined): MessageAttachment[] {
  if (!requestedIds?.length || !prepared?.length) return [];
  const byId = new Map(prepared.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const result: MessageAttachment[] = [];
  for (const id of requestedIds) {
    const dataset = byId.get(id);
    if (!dataset || seen.has(id)) continue;
    seen.add(id);
    result.push({ kind: MessageAttachmentKind.DATASET, name: dataset.name, datasetId: dataset.id, tables: dataset.tables.length, rows: dataset.totalRows });
  }
  return result;
}
