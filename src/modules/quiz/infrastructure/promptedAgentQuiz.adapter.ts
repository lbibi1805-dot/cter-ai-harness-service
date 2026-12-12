import { logger } from '../../../shared/logging/logger';
import { AgentToolName, type PromptedAgentService } from '../../agent';
import type { QuizAgentPort, QuizAgentReply, QuizModelCall } from '../application/interfaces/quizAnswer.interface';
import type { QuizModelTarget } from './interfaces/quizModel.interface';

/** Stage ② through the agent module: AgentRunner with search_vault / read_document / list_folder only. */
export class PromptedAgentQuizAdapter implements QuizAgentPort {
  constructor(
    private readonly agent: PromptedAgentService,
    private readonly target: QuizModelTarget,
  ) {}

  async run(call: QuizModelCall): Promise<QuizAgentReply | null> {
    const outcome = await this.agent.run({
      provider: this.target.provider,
      model: this.target.model,
      systemPrompt: call.systemPrompt,
      content: { textContent: call.text, imageBuffers: call.images },
      label: call.label,
    });
    if (!outcome.ok) {
      logger.info(`[quiz] ${call.label} — agent not used (${outcome.reason})`);
      return null;
    }
    const { run } = outcome;
    return {
      text: run.text,
      toolCalls: run.steps.length,
      searchCalls: run.steps.filter((step) => step.tool === AgentToolName.SEARCH_VAULT).length,
      sources: run.sourcesRead,
      steps: run.steps.map((step) => ({
        tool: step.tool,
        args: step.args,
        sources: step.sources,
        durationMs: step.durationMs,
        ...(step.error ? { error: step.error } : {}),
      })),
    };
  }
}
