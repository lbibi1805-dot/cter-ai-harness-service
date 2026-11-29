/** JSON Schema of a filter list (03 §1.1). */
export const FILTER_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      col: { type: 'string' },
      op: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'in', 'not_in', 'between', 'is_null', 'not_null', 'contains'] },
      value: { description: 'A value, or an array for in / not_in / between.' },
    },
    required: ['col', 'op'],
  },
} as const;

/** JSON Schema of the `dataset_aggregate` DSL (03 §1.1). */
export const DSL_SCHEMA = {
  type: 'object',
  properties: {
    dataset_id: { type: 'string' },
    table: { type: 'string' },
    filter: FILTER_SCHEMA,
    join: {
      type: 'object',
      properties: { table: { type: 'string' }, on: { type: 'array', items: { type: 'array', items: { type: 'string' } } } },
      description: 'Left join another table of the same dataset; its columns become "<table>.<column>".',
    },
    group_by: {
      type: 'array',
      items: { type: 'object', properties: { col: { type: 'string' }, bucket: { type: 'string', description: 'day week month quarter year | bins:<n>' } }, required: ['col'] },
    },
    metrics: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          fn: { type: 'string', enum: ['count', 'count_distinct', 'sum', 'avg', 'min', 'max', 'median', 'p90', 'std'] },
          col: { type: 'string' },
          as: { type: 'string' },
        },
        required: ['fn'],
      },
    },
    sort: { type: 'array', items: { type: 'object', properties: { by: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'] } }, required: ['by'] } },
    limit: { type: 'integer', minimum: 1 },
  },
  required: ['table'],
  additionalProperties: false,
} as const;
