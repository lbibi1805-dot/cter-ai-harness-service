/** Lines used to pick the delimiter / fixed-width boundaries. */
export const DELIMITER_SAMPLE_LINES = 50;
export const MIN_FIXED_WIDTH_LINES = 3;
/** Extra rows read past DATASET_MAX_ROWS for title rows / header / total rows. */
export const TEXT_READER_ROW_SLACK = 50;
/** JSON: nested objects flattened as `a.b.c` up to this depth; arrays of objects → child tables. */
export const JSON_MAX_DEPTH = 5;
export const JSON_PATH_SEPARATOR = '.';
