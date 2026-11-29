/**
 * UUID namespace of Canvas conversations (context v2 — 08): server conversation id = UUID v5(namespace,
 * `canvas:{accountIndex}:{canvasConversationId}`). Fixed forever: changing it would orphan every stored memory.
 */
export const CANVAS_CONVERSATION_NAMESPACE = '6f2f1c9e-8a4b-5d3e-9c1a-2b7e4f0d8a61';
export const CANVAS_CONVERSATION_KEY = (accountIndex: number, conversationId: number) => `canvas:${accountIndex}:${conversationId}`;
