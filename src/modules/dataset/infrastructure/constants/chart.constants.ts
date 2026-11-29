export const CHART_WIDTH = 960;
export const CHART_HEIGHT = 540;
export const CHART_PADDING = 32;
/**
 * Inter (branding font, docs/rules/branding) as two subsets copied from the extension, each registered under its own
 * family so Skia falls back glyph by glyph (Latin → Vietnamese: ơ Đ ộ ₫), then the system sans (FreeSans in the image).
 */
export const CHART_FONT_FILES: ReadonlyArray<[string, string]> = [
  ['assets/fonts/inter-latin.woff2', 'InterLatin'],
  ['assets/fonts/inter-vietnamese.woff2', 'InterVietnamese'],
];
export const CHART_FONT_FAMILY = 'InterLatin, InterVietnamese, FreeSans, "Segoe UI", "Noto Sans", Arial';

/** Dark chitah palette (docs/rules/branding §cfh tokens): Ink background, Cream text, Amber first series. */
export const CHART_THEME = {
  background: '#1A1410',
  text: '#FFF6E5',
  muted: '#B8A890',
  grid: '#3A2E24',
  series: ['#F5A524', '#D9731A', '#FCE3B0', '#47CD89', '#F97066', '#FFB547', '#E8D9BE', '#8F7F6C'],
} as const;
