import type { HttpStatus } from '../../../../shared/http/enums/http.enums';
import type { QuizResultDto, QuizTracedDto } from '../dto/quiz.dto';

/** What the controller sends: status, body at the root, and the X-Quiz-* headers. */
export interface QuizHttpResponse<B = QuizResultDto | QuizTracedDto> {
  status: HttpStatus;
  body: B;
  headers: Record<string, string>;
}
