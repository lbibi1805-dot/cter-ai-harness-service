import type { Router } from '../../../shared/http/router';
import type { AIInvocationService, AIProvider } from '../../ai';
import type { PromptedAgentService } from '../../agent';
import type { QuizAnswerService } from '../application/quizAnswer.service';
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
  /** Test hooks. */
  model?: QuizModelPort;
  agentPort?: QuizAgentPort;
  images?: QuizImageSourcePort | null;
  now?: () => number;
}

export interface QuizModule {
  router: Router;
  service: QuizAnswerService;
}
