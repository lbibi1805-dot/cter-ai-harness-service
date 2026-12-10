import type { HttpStatus } from '../../../../shared/http/enums/http.enums';
import type { QuizAnswerDto, QuizIncompleteDto } from '../dto/quiz.dto';

/** What the controller sends: status, body at the root, and the X-Quiz-* headers. */
export interface QuizHttpResponse {
  status: HttpStatus;
  body: QuizAnswerDto | QuizAnswerDto[] | QuizIncompleteDto;
  headers: Record<string, string>;
}
