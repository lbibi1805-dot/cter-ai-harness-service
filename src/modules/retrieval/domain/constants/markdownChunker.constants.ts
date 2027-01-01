export const H1_PREFIX = '# ';

export const H2_PREFIX = '## ';

export const MARKDOWN_EXTENSION = '.md';

export const PARAGRAPH_BREAK = /\n\n+/;

export const PARAGRAPH_JOINER = '\n\n';

export const EXCALIDRAW_EXTENSION = '.excalidraw.md';

/** From the (commented) `## Drawing` heading and its JSON block to the end of an Obsidian Excalidraw note. */
export const EXCALIDRAW_DRAWING = /^(?:%%[ \t]*\n)?#{1,2} Drawing[ \t]*\n+```(?:compressed-)?json[\s\S]*$/m;
