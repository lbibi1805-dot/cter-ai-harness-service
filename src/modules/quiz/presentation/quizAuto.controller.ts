import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { HttpStatus } from '../../../shared/http/enums/http.enums';
import type { RouteContext } from '../../../shared/http/interfaces/router.interface';
import { sendJson } from '../../../shared/http/response';
import type { QuizAutoAnswerService } from '../application/quizAutoAnswer.service';
import { isAdminAuthorized } from './helpers/quizAuth.helper';
import {
  isQuizAutoTraceRequested,
  toQuizAutoDetailDto,
  toQuizAutoListDto,
  toQuizAutoListQuery,
  toQuizAutoResultDto,
  toQuizAutoRetryDto,
} from './mappers/quizAuto.mapper';

/**
 * Admin-only HTTP adapter for quiz auto-answer results (planning-30122026 02 §6).
 * The quiz router already enforces a token (CHAT_API_TOKEN or ADMIN_TOKEN); this controller
 * additionally requires ADMIN_TOKEN in constant time and fails closed (403) when it is unset.
 */
export class QuizAutoController {
  constructor(
    private readonly auto: QuizAutoAnswerService,
    private readonly adminToken: string | undefined,
  ) {}

  list = async ({ req, res, query }: RouteContext): Promise<void> => {
    this.requireAdmin(req);
    const listQuery = toQuizAutoListQuery(query);
    sendJson(res, HttpStatus.OK, toQuizAutoListDto(this.auto.list(listQuery)));
  };

  detail = async ({ req, res, params, query }: RouteContext): Promise<void> => {
    this.requireAdmin(req);
    const id = params.path;
    const record = this.auto.get(id);
    if (!record) throw new NotFoundError(`Quiz auto result ${id} not found`);
    if (isQuizAutoTraceRequested(query)) {
      const trace = await this.auto.getTrace(id);
      sendJson(res, HttpStatus.OK, toQuizAutoDetailDto(record, trace));
      return;
    }
    sendJson(res, HttpStatus.OK, { result: toQuizAutoResultDto(record) });
  };

  retry = async ({ req, res, params }: RouteContext): Promise<void> => {
    this.requireAdmin(req);
    sendJson(res, HttpStatus.OK, toQuizAutoRetryDto(this.auto.retry(params.path)));
  };

  private requireAdmin(req: RouteContext['req']): void {
    if (!isAdminAuthorized(req.headers.authorization, this.adminToken)) {
      throw new ForbiddenError('Quiz auto results require ADMIN_TOKEN');
    }
  }
}
