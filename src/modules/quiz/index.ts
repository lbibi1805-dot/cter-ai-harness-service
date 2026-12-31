import { Router } from '../../shared/http/router';
import { logger } from '../../shared/logging/logger';
import { QuizAnswerService } from './application/quizAnswer.service';
import { QuizAutoAnswerService } from './application/quizAutoAnswer.service';
import { QuizAutoQueue } from './application/quizAutoQueue.service';
import { QuizAutoResultStore } from './application/quizAutoResultStore.service';
import { AIInvocationQuizModel } from './infrastructure/aiInvocationQuizModel.adapter';
import { CaptureQuizAutoSink } from './infrastructure/captureQuizAutoSink.adapter';
import { CaptureQuizImageSource } from './infrastructure/captureQuizImage.adapter';
import { NoopQuizAutoRepository } from './infrastructure/noopQuizAutoRepository.adapter';
import { ObjectStorageQuizAutoRepository } from './infrastructure/objectStorageQuizAutoRepository.adapter';
import { PromptedAgentQuizAdapter } from './infrastructure/promptedAgentQuiz.adapter';
import { QuizAutoController } from './presentation/quizAuto.controller';
import { createQuizAutoRoutes } from './presentation/quizAuto.routes';
import { QuizController } from './presentation/quiz.controller';
import { createQuizRoutes } from './presentation/quiz.routes';
import type { QuizModule, QuizModuleConfig, QuizModuleDeps } from './interfaces/quizModule.interface';

export type { QuizModule, QuizModuleConfig, QuizModuleDeps } from './interfaces/quizModule.interface';

/**
 * `POST /api/quiz/answer` (planning-07122026-quiz-answer-agent) + admin-only `/api/quiz/auto-results*`
 * (planning-30122026-ldb-capture-quiz-answer): capture uploads → quiz auto-answer → RAM ring + R2 `quiz-auto/`.
 */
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
  const routes = createQuizRoutes(new QuizController(service, config.adminToken));
  let autoSink: QuizModule['autoSink'] = null;
  let autoReady: QuizModule['autoReady'];
  const autoConfig = deps.auto;
  if (autoConfig) {
    const canRun = autoConfig.enabled && enabled && config.aiConfigured && !!images && !!deps.storage;
    const repo = deps.storage ? new ObjectStorageQuizAutoRepository(deps.storage) : new NoopQuizAutoRepository();
    const store = new QuizAutoResultStore(repo, {
      historySize: autoConfig.historySize,
      ttlMs: autoConfig.ttlMs,
      ...(deps.now ? { now: deps.now } : {}),
    });
    const queue = new QuizAutoQueue(autoConfig.maxPending);
    const auto = new QuizAutoAnswerService(autoConfig, {
      quiz: service,
      store,
      queue,
      triggerWindow: deps.triggerWindow ?? null,
      ...(deps.now ? { now: deps.now } : {}),
    });
    routes.push(...createQuizAutoRoutes(new QuizAutoController(auto, config.adminToken)));
    if (canRun) {
      autoSink = new CaptureQuizAutoSink(auto);
      autoReady = auto.hydrate();
      logger.info(`[quiz-auto] enabled · folders=${autoConfig.folders.join(',')} triggerWindow=${deps.triggerWindow ? `${autoConfig.triggerWindowMs}ms` : 'off (no trigger relay)'} maxPending=${autoConfig.maxPending} history=${autoConfig.historySize} ttl=${Math.round(autoConfig.ttlMs / 60_000)}m timeout=${autoConfig.jobTimeoutMs}ms`);
      if (!deps.triggerWindow) logger.warn('[quiz-auto] CAPTURE_TRIGGER_ENABLED is off: every PNG/JPEG uploaded into the allowlisted folders is answered (AI credits on public upload)');
    } else if (autoConfig.enabled) {
      const missing = [
        !enabled && 'CHAT_API_TOKEN',
        !config.aiConfigured && 'AI key',
        !images && 'capture module (CAPTURE_API_KEY)',
        !deps.storage && 'storage',
      ].filter((name): name is string => !!name);
      logger.warn(`[quiz-auto] QUIZ_AUTO_ENABLED=1 but auto-answer is a no-op — missing ${missing.join(', ')}`);
    } else {
      logger.info('[quiz-auto] disabled (QUIZ_AUTO_ENABLED=0)');
    }
  }
  return {
    router: new Router(routes, [config.chatApiToken, config.adminToken]),
    service,
    autoSink,
    ...(autoReady ? { autoReady } : {}),
  };
}

export { QuizAnswerService } from './application/quizAnswer.service';
export { QuizAutoAnswerService } from './application/quizAutoAnswer.service';
export { QuizAutoQueue } from './application/quizAutoQueue.service';
export { QuizAutoResultStore } from './application/quizAutoResultStore.service';
export { CaptureQuizAutoSink } from './infrastructure/captureQuizAutoSink.adapter';
export { ObjectStorageQuizAutoRepository } from './infrastructure/objectStorageQuizAutoRepository.adapter';
export { NoopQuizAutoRepository } from './infrastructure/noopQuizAutoRepository.adapter';
export { QuizAnswerMode, QuizOutcome } from './application/enums/quizAnswer.enums';
export { QuizAutoErrorCode, QuizAutoStatus } from './application/enums/quizAuto.enums';
export {
  DEFAULT_QUIZ_AUTO_CONFIG,
  QUIZ_AUTO_DEFAULT_FOLDER,
  QUIZ_AUTO_HYDRATE_WAIT_MS,
  QUIZ_AUTO_LIMITS,
  QUIZ_AUTO_LIST_DEFAULT_LIMIT,
  QUIZ_AUTO_LIST_MAX_LIMIT,
} from './application/constants/quizAuto.constants';
export type * from './application/interfaces/quizAnswer.interface';
export type * from './application/interfaces/quizAuto.interface';
export type { QuizAutoAnswerPort } from './application/quizAutoAnswer.service';
export * from './domain';
export { QuizApiPath, QuizHeader, QuizErrorCode, QuizQueryParam } from './presentation/enums/quiz.enums';
export { QUIZ_OPENAPI_PATHS } from './presentation/constants/quizOpenApi.constants';
