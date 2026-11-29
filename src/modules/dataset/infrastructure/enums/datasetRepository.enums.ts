/** Object names inside `datasets/<id>/`. */
export enum DatasetObjectName {
  RAW = 'raw',
  IR = 'ir',
  MANIFEST = 'manifest.json',
  PROFILE = 'profile.json',
  INSPECT = 'inspect.md',
  CHARTS = 'charts',
}

export enum DatasetContentType {
  JSON = 'application/json',
  GZIP = 'application/gzip',
  BINARY = 'application/octet-stream',
  MARKDOWN = 'text/markdown; charset=utf-8',
  PNG = 'image/png',
}
