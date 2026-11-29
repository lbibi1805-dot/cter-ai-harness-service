export enum DatasetApiPath {
  UPLOAD = '/api/datasets',
  /** `/api/datasets/{id}`, `/api/datasets/{id}/inspect`, `/api/datasets/{id}/charts/{chartId}` */
  ITEM_PREFIX = '/api/datasets/',
  INSPECT_SEGMENT = 'inspect',
  CHARTS_SEGMENT = 'charts',
}

/** Upload metadata travels in headers or the query (the body is the raw file). */
export enum DatasetUploadParam {
  NAME = 'name',
  ENCODING = 'encoding',
  CONVERSATION_ID = 'conversationId',
  NAME_HEADER = 'x-file-name',
}
