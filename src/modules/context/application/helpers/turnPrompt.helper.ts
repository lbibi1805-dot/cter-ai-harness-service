import { createHash } from 'crypto';
import type { PromptContent } from '../../../ai';
import { layoutConversationMemory } from '../../../ai/domain/helpers/promptLayers.helper';
import type { PromptCacheLayout } from '../../../ai/domain/enums/promptLayout.enums';
import type { AssembledContext } from '../../domain/interfaces/context.interface';
import { HASH_PREFIX_CHARS } from '../constants/turnPrompt.constants';

/**
 * The assembled layers placed into the prompt content for the layout — the ONE place that does it, so a live
 * turn (`ConversationTurnService.begin`) and the offline replay (`ContextReplayService`) build the same prompt.
 */
export function layoutTurnContent(assembled: AssembledContext, base: PromptContent, layout: PromptCacheLayout): PromptContent {
  return layoutConversationMemory(
    { ...base, jitContext: assembled.jitText || undefined },
    { summary: assembled.summary, registry: assembled.registry, memoryV1: assembled.memory, state: assembled.state, workspace: assembled.workspace },
    layout,
  );
}

/** sha256 prefix (manifest `promptHash`, same length as `prompt_version`). */
export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, HASH_PREFIX_CHARS);
}
