import { describe, it, expect } from 'vitest';
import { createCovestroInterviewHandler } from '../../../../src/modules/skills/interview/covestroInterview.handler';

describe('Covestro interview skill prompt', () => {
  it('reads the files together, keeps their order and compiles once', async () => {
    let active = 0;
    let peak = 0;
    let reads = 0;
    const handler = createCovestroInterviewHandler({
      vaultDocuments: {
        readDocument: async (file) => {
          reads++;
          peak = Math.max(peak, ++active);
          await new Promise((resolve) => setTimeout(resolve, file.includes('01-overview') ? 20 : 1));
          active--;
          return `BODY ${file} $& end`;
        },
      },
    });
    const prompt = await handler.buildSystemPrompt();
    const firstReads = reads;
    await handler.buildSystemPrompt();
    expect(reads).toBe(firstReads);
    expect(peak).toBe(firstReads);
    expect(prompt.indexOf('cws/01-overview.md')).toBeLessThan(prompt.indexOf('cws/01-high-level-design.md'));
    expect(prompt).toContain('cws/01-overview.md $& end');
    expect(handler.lowLatency).toBe(true);
  });

  it('does not cache a prompt built while storage was failing', async () => {
    let failing = true;
    const handler = createCovestroInterviewHandler({
      vaultDocuments: { readDocument: async () => { if (failing) throw new Error('R2 down'); return 'RECOVERED'; } },
    });
    expect(await handler.buildSystemPrompt()).toContain('read error');
    failing = false;
    expect(await handler.buildSystemPrompt()).toContain('RECOVERED');
  });
});
