/** Tables kept in memory between tool calls (512 MB Render box: keep it small). */
export const TABLE_CACHE_SIZE = 4;
/** FK: share of distinct child values found in the parent key (03 §3.1). */
export const RELATION_MIN_COVERAGE = 0.9;
export const RELATION_MAX_DISTINCT = 200_000;
export const RELATION_FD_SAMPLE_ROWS = 5_000;
