// Offline replay of one answer's context (planning 22/11 context v2 — P2.5, 07 §6).
// Rebuilds the prompt the answer saw from the database (messages before it, artifacts that existed, the Fact Ledger
// as of the `ledger_upto_seq` in its manifest) with the same assembler as the live turn, and compares the hash with
// `messages.context_manifest.promptHash`. READ-ONLY: two SELECTs, never a write, no model call.
// Usage: npm run replay:context -- <conversationId> <assistantMessageId> [--prompt]
//   --prompt  also prints the rebuilt history / tail / question (to diff, or to paste into another model).
// Reads DATABASE_URL (+ VAULT_STORAGE_PROVIDER) from .env: point it at the Neon DEV branch only, never prod.
import 'dotenv/config';
import { loadConfig } from '../src/bootstrap/config/loadConfig';
import { ContextReplayService, promptVersionOf, staticPrefixOf } from '../src/modules/context';
import { createConversationStore } from '../src/modules/conversation-store';

const PROMPT_FLAG = '--prompt';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [conversationId, messageId] = args.filter((a) => !a.startsWith('--'));
  if (!conversationId || !messageId) {
    console.log('usage: npm run replay:context -- <conversationId> <assistantMessageId> [--prompt]');
    process.exitCode = 2;
    return;
  }
  const config = loadConfig();
  const store = createConversationStore(config.database);
  const promptVersion = promptVersionOf(staticPrefixOf(config.prompts.systemPrompt, config.context.settings.promptLayout));
  const report = await new ContextReplayService(store, config.context.settings, promptVersion).replay(conversationId, messageId);
  console.log(`turn T${report.turn} (${report.mode}) · manifest ${report.expectedHash} · replay ${report.actualHash} · ${report.match ? 'MATCH' : 'MISMATCH'}`);
  for (const note of report.notes) console.log(`  note: ${note}`);
  if (args.includes(PROMPT_FLAG)) console.log(JSON.stringify(report.prompt, null, 2));
  if (!report.match) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
