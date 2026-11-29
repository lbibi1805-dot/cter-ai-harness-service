import { InvalidToolArgumentsError } from '../../../agent/domain';
import type { ChartRef } from '../../application/interfaces/datasetService.interface';

/**
 * Per-request state shared by the dataset tools of one turn: which datasets the model may touch (only the
 * turn's own — 05 T5), the charts it rendered (attached to the answer, at most DATASET_MAX_CHARTS_PER_ANSWER)
 * and every tool output (for the "numbers come from tools" check, 03 §2).
 */
export class DatasetToolContext {
  readonly charts: ChartRef[] = [];
  readonly outputs: string[] = [];

  constructor(
    readonly datasetIds: readonly string[],
    readonly maxCharts: number,
  ) {}

  /** The given id, or the only / first dataset of the turn when the model omits it. */
  resolve(raw: unknown): string {
    const id = typeof raw === 'string' && raw.trim() ? raw.trim() : this.datasetIds[0];
    if (!id) throw new InvalidToolArgumentsError('no dataset in this conversation');
    if (!this.datasetIds.includes(id)) throw new InvalidToolArgumentsError(`dataset "${id}" is not attached to this conversation. Available: ${this.datasetIds.join(', ')}`);
    return id;
  }

  record(output: string): string {
    this.outputs.push(output);
    return output;
  }
}
