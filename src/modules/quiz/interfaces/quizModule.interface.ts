import type { Router } from '../../../shared/http/router';
import type { ObjectStorage } from '../../../shared/storage';
import type { AIInvocationService, AIProvider } from '../../ai';
import type { PromptedAgentService } from '../../agent';
import type { CaptureImageSink } from '../../capture';
import type { QuizAnswerService } from '../application/quizAnswer.service';
import type { QuizAutoConfig, QuizAutoHydrateResult, QuizTriggerWindowPort } from '../application/interfaces/quizAuto.interface';
import type { QuizAgentPort, QuizImageSourcePort, QuizModelPort } from '../application/interfaces/quizAnswer.interface';
import type { CaptureKeyReader } from '../infrastructure/interfaces/quizModel.interface';

/** No env of its own (planning-07122026 03 §3): token + the agent model come from existing settings. */
export interface QuizModuleConfig {
  /** CHAT_API_TOKEN; unset = /api/quiz/answer answers 503. */
  chatApiToken?: string;
  /** ADMIN_TOKEN, accepted too so the monitoring UI (temporary Quiz Lab page) can call it, like /api/conversations. */
  adminToken?: string;
  /** The agent model reused for both stages: `openai` / DEFAULT_MODEL_OPENAI. */
  provider: AIProvider;
  model: string;
  /** A direct or OpenRouter key exists for `provider`. */
  aiConfigured: boolean;
}

export interface QuizModuleDeps {
  invocation: AIInvocationService;
  agent: PromptedAgentService;
  /** Capture service (null = capture module off: requests with `captures` → 503). */
  captures: CaptureKeyReader | null;
  /** Object storage of the app bucket for `quiz-auto/` records + traces; absent = auto results are RAM-only. */
  storage?: ObjectStorage;
  /** `QUIZ_AUTO_*` settings (planning-30122026); absent = auto-answer routes are not mounted. */
  auto?: QuizAutoConfig;
  /** Capture trigger relay (CaptureTriggerQueue satisfies it); null/absent = trigger off, F4 skipped. */
  triggerWindow?: QuizTriggerWindowPort | null;
  /** Test hooks. */
  model?: QuizModelPort;
  agentPort?: QuizAgentPort;
  images?: QuizImageSourcePort | null;
  now?: () => number;
}

export interface QuizModule {
  router: Router;
  service: QuizAnswerService;
  /** Non-null only when auto-answer is fully wired; wire with `capture.service.addSink(autoSink)`. */
  autoSink: CaptureImageSink | null;
  /** Resolves when the boot hydrate from R2 finishes (present only when auto-answer is wired). */
  autoReady?: Promise<QuizAutoHydrateResult>;
}
