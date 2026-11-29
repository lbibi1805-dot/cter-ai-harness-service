import type { PromptContent } from '../../ai';
import { artifactAlias, estimateTokens } from './contextAssembler';
import { ContextLayer } from './enums/context.enums';
import { activeFacts, changedFacts } from './factLedger';
import type { ContextManifest, ManifestInput, ManifestLayer } from './interfaces/contextManifest.interface';

/**
 * The dynamic TEXT of a prompt as one canonical string (history roles + texts, V1 memory, tail, question; images are
 * left out so a replay without object storage still matches). Hashing it gives the manifest's `promptHash`: the same input always gives the same hash, which is
 * what the offline replay checks (07 §6).
 */
export function promptFingerprint(content: Pick<PromptContent, 'history' | 'memory' | 'jitContext' | 'textContent'>): string {
  return JSON.stringify({
    history: (content.history ?? []).map((t) => [t.role, t.text]),
    memory: content.memory ?? '',
    tail: content.jitContext ?? '',
    question: content.textContent,
  });
}

function layer(name: ContextLayer, text: string, ids?: string[]): ManifestLayer {
  return { name, tokens: estimateTokens(text), ...(ids && ids.length ? { ids } : {}) };
}

/** Manifest of one answer: layers with token estimates and ids, ledger ids, hashes (07 §6). `hash` is injected (domain stays I/O free). */
export function buildContextManifest(input: ManifestInput, hash: (text: string) => string): ContextManifest {
  const { assembled, content, ledger } = input;
  const historyText = (content.history ?? []).map((t) => t.text).join('\n');
  const activeIds = activeFacts(ledger).map((f) => f.id);
  const changedIds = changedFacts(ledger).map((f) => f.id);
  const jitIds = [...assembled.jitImages.map(artifactAlias), ...(assembled.resolvedRefs?.ids ?? [])];
  const layers = [
    layer(ContextLayer.SUMMARY, assembled.summary),
    layer(ContextLayer.HISTORY, historyText),
    layer(ContextLayer.REGISTRY, assembled.registry),
    layer(ContextLayer.STATE, assembled.state, activeIds),
    layer(ContextLayer.WORKSPACE, assembled.workspace, input.workspace?.focus),
    layer(ContextLayer.JIT, assembled.jitText, [...new Set(jitIds)]),
    layer(ContextLayer.QUESTION, content.textContent),
  ].filter((l) => l.tokens > 0);
  return {
    v: 1,
    mode: input.mode,
    layout: input.layout,
    turn: input.turn,
    promptHash: hash(promptFingerprint(content)),
    prefixHash: input.prefixHash,
    historyTurns: content.history?.length ?? 0,
    layers,
    ledger: { uptoSeq: input.ledgerUptoSeq, activeIds, changedIds },
    summaryUptoSeq: input.summaryUptoSeq,
    artifactCount: input.artifactCount,
    ...(input.reply ? { reply: input.reply } : {}),
    staleState: input.ledgerUptoSeq < input.lastSeq || !!input.stillRunning,
    waitedMs: Math.round(input.waitedMs ?? 0),
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.stillRunning ? { stillRunning: true as const } : {}),
    ...(input.workspace ? { workspace: { rev: input.workspace.rev, focus: input.workspace.focus, outline: input.workspace.outline, omitted: input.workspace.omitted } } : {}),
  };
}

/** `[context] full T6 hist=8 ledger=3/1 upto=10 tokens≈2.1k prompt=ab12cd (conv 1234abcd)` — one line per request. */
export function manifestLogLine(manifest: ContextManifest, conversationId: string): string {
  const tokens = manifest.layers.reduce((sum, l) => sum + l.tokens, 0);
  const reply = manifest.reply ? ` chain=${manifest.reply.depth}` : '';
  const ws = manifest.workspace ? ` rev=${manifest.workspace.rev} focus=${manifest.workspace.focus.length} outline=${manifest.workspace.outline.length} omitted=${manifest.workspace.omitted.length}` : '';
  const stale = manifest.staleState ? ' stale' : '';
  return `[context] ${manifest.intent ? `${manifest.intent} ` : ''}${manifest.mode} T${manifest.turn}${ws} hist=${manifest.historyTurns}${reply} ledger=${manifest.ledger.activeIds.length}/${manifest.ledger.changedIds.length} upto=${manifest.ledger.uptoSeq}${stale} tokens≈${(tokens / 1000).toFixed(1)}k prompt=${manifest.promptHash} (conv ${conversationId.slice(0, 8)})`;
}
