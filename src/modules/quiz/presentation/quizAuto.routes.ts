import { HttpMethod } from '../../../shared/http/enums/http.enums';
import { exactPath, wildcardPath } from '../../../shared/http/helpers/router.helper';
import type { PathMatcher, Route } from '../../../shared/http/interfaces/router.interface';
import { QuizApiPath } from './enums/quiz.enums';
import type { QuizAutoController } from './quizAuto.controller';

const BASE = `${QuizApiPath.AUTO_RESULTS}/`;

/** `/api/quiz/auto-results/{id}` — one path segment, never the `/{id}/retry` child. */
function detailPath(): PathMatcher {
  return (pathname) => {
    if (!pathname.startsWith(BASE)) return null;
    const rest = pathname.slice(BASE.length);
    if (!rest || rest.includes('/')) return null;
    return { path: decodeURIComponent(rest) };
  };
}

/** Admin-only auto-answer routes; `requiresAuth` lets the quiz router check the token first (401), the controller then demands ADMIN_TOKEN (403). */
export function createQuizAutoRoutes(controller: QuizAutoController): Route[] {
  return [
    { method: HttpMethod.GET, match: exactPath(QuizApiPath.AUTO_RESULTS), requiresAuth: true, handler: controller.list },
    { method: HttpMethod.POST, match: wildcardPath(BASE, '/retry'), requiresAuth: true, handler: controller.retry },
    { method: HttpMethod.GET, match: detailPath(), requiresAuth: true, handler: controller.detail },
  ];
}
