import { ValidationError } from '../../../../shared/errors';

/**
 * A file that cannot become a dataset, with the reason the user sees. `tabular` = it is (or claims to be)
 * table data — dangerous, too big, broken — so the caller must say why; false = not table data at all.
 */
export class DatasetRejectedError extends ValidationError {
  constructor(message: string, readonly tabular: boolean, readonly hint?: string) {
    super(message);
  }
}
