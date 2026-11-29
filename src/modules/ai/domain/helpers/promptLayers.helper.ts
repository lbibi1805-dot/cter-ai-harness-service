import { SUMMARY_TURN_ACK, SUMMARY_TURN_HEADER } from '../constants/promptLayers.constants';
import { ConversationRole } from '../enums/ai.enums';
import { PromptCacheLayout } from '../enums/promptLayout.enums';
import type { ConversationTurn, PromptContent } from '../interfaces/promptContent.interface';

/** Appends conversation memory (summary + artifact registry) after the static system prompt (layout V1). */
export function withMemory(systemPrompt: string, memory: string | undefined): string {
  return memory?.trim() ? `${systemPrompt}\n\n${memory.trim()}` : systemPrompt;
}

/** Puts just-in-time artifacts in front of the user content (before RAG context and question). */
export function withJit(userContent: string, jit: string | undefined): string {
  return jit?.trim() ? `${jit.trim()}\n\n${userContent}` : userContent;
}

/**
 * Appends the static reminder (`prompts/policies/reminder.md`) after the user's question (12/11 02 Bước 3):
 * the same bytes on every request, so the cacheable prefix does not change.
 */
export function withReminder(textContent: string, reminder: string | undefined): string {
  return reminder?.trim() ? `${textContent}\n\n${reminder.trim()}` : textContent;
}

/** Layer ② of layout V2: the summary as the first (user) history turn plus a static assistant ack. */
export function summaryTurns(summary: string | undefined): ConversationTurn[] {
  if (!summary?.trim()) return [];
  return [
    { role: ConversationRole.USER, text: `${SUMMARY_TURN_HEADER}\n${summary.trim()}` },
    { role: ConversationRole.ASSISTANT, text: SUMMARY_TURN_ACK },
  ];
}

/**
 * Places the conversation memory layers into the content for the chosen layout
 * (producer side, used by the context module):
 * - V1: `memory` = summary + registry (the consumer appends it to the system prompt);
 * - V2: summary → first history turns, registry → in front of the JIT artifacts (tail).
 * `state` (⑤' CONVERSATION STATE: ledger + current turn label) changes every turn, so in both layouts it goes to
 * the tail, after the registry and before the JIT artifacts — near the question, never in the cached prefix. The
 * coding turn's `workspace` (⑤'': code skills + WORKSPACE, context v2 — 07 §4) follows the state.
 */
export function layoutConversationMemory(
  content: PromptContent,
  layers: { summary?: string; registry?: string; memoryV1?: string; state?: string; workspace?: string },
  layout: PromptCacheLayout,
): PromptContent {
  if (layout === PromptCacheLayout.V1) {
    const tail = [layers.state, layers.workspace, content.jitContext].filter((s) => s?.trim()).join('\n\n');
    return { ...content, memory: layers.memoryV1 || undefined, jitContext: tail || undefined };
  }
  const tail = [layers.registry, layers.state, layers.workspace, content.jitContext].filter((s) => s?.trim()).join('\n\n');
  return {
    ...content,
    history: [...summaryTurns(layers.summary), ...(content.history ?? [])],
    memory: undefined,
    jitContext: tail || undefined,
  };
}

/**
 * Consumer side (single-shot preparer, agent answerer): returns the system prompt and the
 * user text with the memory/JIT layers placed for the layout. V2 never touches the system
 * prompt: any `memory` still set goes to the tail with the JIT artifacts.
 */
export function placeMemory(systemPrompt: string, content: PromptContent, layout: PromptCacheLayout): { systemPrompt: string; textContent: string } {
  if (layout === PromptCacheLayout.V1) {
    return { systemPrompt: withMemory(systemPrompt, content.memory), textContent: withJit(content.textContent, content.jitContext) };
  }
  const tail = [content.memory, content.jitContext].filter((s) => s?.trim()).map((s) => s!.trim()).join('\n\n');
  return { systemPrompt, textContent: withJit(content.textContent, tail) };
}
