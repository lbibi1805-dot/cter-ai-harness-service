/** Messages read to replay one answer: the store's own cap of a conversation detail (all messages of a long chat). */
export const REPLAY_MAX_MESSAGES = 500;

export const REPLAY_NOTE = {
  noManifest: 'the message has no context manifest (answered before migration 010, or CONTEXT_MANIFEST_ENABLED=false)',
  summaryChanged: (then: number, now: number) => `the summary was rewritten since (covered up to seq ${then}, now ${now}): the current summary text is used`,
  prefixChanged: (then: string, now: string) => `the static prompt changed since (prefix ${then} → ${now})`,
  layoutChanged: (then: string, now: string) => `PROMPT_CACHE_LAYOUT changed since (${then} → ${now}): replayed with ${then}`,
  rulesOnly: 'the replay resolves artifacts by rules only (an aux or UI resolution at the time can change the JIT block)',
  workspaceChanged: (then: number, now: number) => `the code workspace moved since (rev ${then} → ${now}): plan / journal / files are replayed as they are now`,
} as const;
