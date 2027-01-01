import { EXCALIDRAW_DRAWING, EXCALIDRAW_EXTENSION } from '../constants/markdownChunker.constants';
import { CHARS_PER_TOKEN, CHUNK_MAX_TOKENS, CHUNK_OVERLAP_TOKENS, PARAGRAPH_MAX_TOKENS } from '../constants/retrieval.constants';
import { estimateTokens } from '../markdownChunker';

/** The last paragraphs whose combined size stays within CHUNK_OVERLAP_TOKENS. */
export function trailingOverlap(paragraphs: string[]): string[] {
  const overlap: string[] = [];
  let tokens = 0;
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const paragraphTokens = estimateTokens(paragraphs[i]);
    if (tokens + paragraphTokens > CHUNK_OVERLAP_TOKENS) break;
    overlap.unshift(paragraphs[i]);
    tokens += paragraphTokens;
  }
  return overlap;
}

/** An Excalidraw note keeps its text elements; the drawing JSON (coordinates, styles) is not searchable knowledge. */
export function dropDrawingData(source: string, content: string): string {
  return source.toLowerCase().endsWith(EXCALIDRAW_EXTENSION) ? content.replace(EXCALIDRAW_DRAWING, '') : content;
}

/** Cuts a paragraph above PARAGRAPH_MAX_TOKENS into pieces of at most CHUNK_MAX_TOKENS; others are returned whole. */
export function splitLongParagraph(paragraph: string): string[] {
  if (estimateTokens(paragraph) <= PARAGRAPH_MAX_TOKENS) return [paragraph];
  const maxChars = CHUNK_MAX_TOKENS * CHARS_PER_TOKEN;
  const pieces: string[] = [];
  let rest = paragraph;
  while (rest.length > maxChars) {
    const cut = cutPosition(rest, maxChars);
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  pieces.push(rest);
  return pieces.filter((piece) => piece.trim().length > 0);
}

/** After the last line break, else the last space, in the second half of the window; else a hard cut. */
function cutPosition(text: string, maxChars: number): number {
  for (const separator of ['\n', ' ']) {
    const at = text.lastIndexOf(separator, maxChars - 1);
    if (at >= maxChars / 2) return at + 1;
  }
  const splitsSurrogatePair = /[\uD800-\uDBFF]/.test(text[maxChars - 1]);
  return splitsSurrogatePair ? maxChars - 1 : maxChars;
}
