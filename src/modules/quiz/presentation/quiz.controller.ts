import { readJsonBody } from '../../../shared/http/body';
import type { RouteContext } from '../../../shared/http/interfaces/router.interface';
import { sendJson } from '../../../shared/http/response';
import type { QuizAnswerService } from '../application/quizAnswer.service';
import { MAX_QUIZ_BODY_BYTES } from './constants/quiz.constants';
import { toQuizAnswerOptions, toQuizAnswerRequest, toQuizResponse } from './mappers/quiz.mapper';

/** HTTP adapter of the Quiz Answer Agent: parse → QuizAnswerService.answer → body at the root (or `{ result, trace }` on `?trace=1`) + X-Quiz-* headers. */
export class QuizController {
  constructor(
    private readonly service: QuizAnswerService,
    /** ADMIN_TOKEN: only it may ask for `?trace=1` (04-trace-view). */
    private readonly adminToken: string | undefined,
  ) {}

  answer = async ({ req, res, query }: RouteContext): Promise<void> => {
    this.service.ensureEnabled();
    const request = toQuizAnswerRequest(await readJsonBody(req, MAX_QUIZ_BODY_BYTES));
    const options = toQuizAnswerOptions(req, query, this.adminToken);
    const response = toQuizResponse(await this.service.answer(request, options), options);
    for (const [name, value] of Object.entries(response.headers)) res.setHeader(name, value);
    sendJson(res, response.status, response.body);
  };
}
