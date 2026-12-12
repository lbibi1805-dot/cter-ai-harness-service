import { Router } from '../../shared/http/router';
import { logger } from '../../shared/logging/logger';
import { QuizAnswerService } from './application/quizAnswer.service';
import { AIInvocationQuizModel } from './infrastructure/aiInvocationQuizModel.adapter';
import { CaptureQuizImageSource } from './infrastructure/captureQuizImage.adapter';
import { PromptedAgentQuizAdapter } from './infrastructure/promptedAgentQuiz.adapter';
import { QuizController } from './presentation/quiz.controller';
import { createQuizRoutes } from './presentation/quiz.routes';
import type { QuizModule, QuizModuleConfig, QuizModuleDeps } from './interfaces/quizModule.interface';

export type { QuizModule, QuizModuleConfig, QuizModuleDeps } from './interfaces/quizModule.interface';

/** `POST /api/quiz/answer` (planning-07122026-quiz-answer-agent): quiz images → complete questions → agentic RAG → answers. */
export function createQuizModule(config: QuizModuleConfig, deps: QuizModuleDeps): QuizModule {
  const enabled = !!config.chatApiToken;
  if (!enabled) logger.info('[quiz] CHAT_API_TOKEN not set — /api/quiz/answer disabled');
  const target = { provider: config.provider, model: config.model };
  const images = deps.images !== undefined ? deps.images : deps.captures ? new CaptureQuizImageSource(deps.captures) : null;
  const service = new QuizAnswerService(
    { enabled, aiConfigured: config.aiConfigured },
    {
      model: deps.model ?? new AIInvocationQuizModel(deps.invocation, target),
      agent: deps.agentPort ?? new PromptedAgentQuizAdapter(deps.agent, target),
      images,
      ...(deps.now ? { now: deps.now } : {}),
    },
  );
  return { router: new Router(createQuizRoutes(new QuizController(service, config.adminToken)), [config.chatApiToken, config.adminToken]), service };
}

export { QuizAnswerService } from './application/quizAnswer.service';
export { QuizAnswerMode, QuizOutcome } from './application/enums/quizAnswer.enums';
export type * from './application/interfaces/quizAnswer.interface';
export * from './domain';
export { QuizApiPath, QuizHeader, QuizErrorCode, QuizQueryParam } from './presentation/enums/quiz.enums';
export { QUIZ_OPENAPI_PATHS } from './presentation/constants/quizOpenApi.constants';
