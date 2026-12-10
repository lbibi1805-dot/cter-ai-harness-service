import { HttpMethod } from '../../../shared/http/enums/http.enums';
import { exactPath } from '../../../shared/http/helpers/router.helper';
import type { Route } from '../../../shared/http/interfaces/router.interface';
import { QuizApiPath } from './enums/quiz.enums';
import type { QuizController } from './quiz.controller';

/** Needs `Authorization: Bearer <CHAT_API_TOKEN>`, like /api/c4 (it spends AI credits). */
export function createQuizRoutes(controller: QuizController): Route[] {
  return [{ method: HttpMethod.POST, match: exactPath(QuizApiPath.ANSWER), requiresAuth: true, handler: controller.answer }];
}
