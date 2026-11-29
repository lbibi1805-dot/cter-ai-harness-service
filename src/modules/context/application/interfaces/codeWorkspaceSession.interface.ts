/** `propose_patch` arguments: SEARCH/REPLACE on `baseVersion`, or a whole `newFile`. */
export interface PatchProposal {
  path: string;
  baseVersion?: number;
  search?: string;
  replace?: string;
  newFile?: string;
}

/** A tool answer the model reads (`ok: false` = refused, it should correct itself). */
export interface SessionReply {
  ok: boolean;
  text: string;
}
