import * as fs from 'fs';
import * as path from 'path';
import { GlobalFonts, createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { ChartKind, type ChartData, type ChartRenderer } from '../domain';
import { CHART_FONT_FAMILY, CHART_FONT_FILES, CHART_HEIGHT, CHART_PADDING, CHART_THEME, CHART_WIDTH } from './constants/chart.constants';

let fontsRegistered = false;

/** Inter (branding) from `assets/fonts/`; falls back to the system sans (ttf-freefont in the image). */
function registerFonts(): void {
  if (fontsRegistered) return;
  fontsRegistered = true;
  for (const [file, family] of CHART_FONT_FILES) {
    const absolute = path.resolve(process.cwd(), file);
    if (fs.existsSync(absolute)) GlobalFonts.registerFromPath(absolute, family);
  }
}

function niceStep(range: number, ticks: number): number {
  const raw = range / Math.max(1, ticks);
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const unit = raw / power;
  return (unit < 1.5 ? 1 : unit < 3 ? 2 : unit < 7 ? 5 : 10) * power;
}

function niceScale(min: number, max: number): { min: number; max: number; step: number } {
  if (min === max) {
    const pad = Math.abs(min) || 1;
    return niceScale(min - pad, max + pad);
  }
  const step = niceStep(max - min, 5);
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
}

function label(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${(value / 1e3).toFixed(0)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(abs < 1 ? 3 : 1);
}

function truncate(ctx: SKRSContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}

interface Plot {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Server-side PNG charts with `@napi-rs/canvas` (D7) in the dark chitah theme (Ink background, Cream text,
 * Amber first series — docs/rules/branding). Draws exactly the numbers in ChartData; computes nothing.
 */
export class CanvasChartRenderer implements ChartRenderer {
  async render(chart: ChartData): Promise<Buffer> {
    registerFonts();
    const canvas = createCanvas(CHART_WIDTH, CHART_HEIGHT);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = CHART_THEME.background;
    ctx.fillRect(0, 0, CHART_WIDTH, CHART_HEIGHT);
    ctx.fillStyle = CHART_THEME.text;
    ctx.font = `600 22px ${CHART_FONT_FAMILY}, sans-serif`;
    ctx.fillText(truncate(ctx, chart.title, CHART_WIDTH - 2 * CHART_PADDING), CHART_PADDING, 38);
    const legend = chart.series.length > 1;
    const plot: Plot = { x: CHART_PADDING + 56, y: 64 + (legend ? 24 : 0), w: CHART_WIDTH - CHART_PADDING * 2 - 64, h: CHART_HEIGHT - 64 - (legend ? 24 : 0) - 86 };
    if (legend) this.legend(ctx, chart);
    if (chart.kind === ChartKind.BOX) this.box(ctx, chart, plot);
    else if (chart.kind === ChartKind.SCATTER) this.scatter(ctx, chart, plot);
    else this.categorical(ctx, chart, plot);
    ctx.fillStyle = CHART_THEME.muted;
    ctx.font = `14px ${CHART_FONT_FAMILY}, sans-serif`;
    if (chart.xLabel) ctx.fillText(truncate(ctx, chart.xLabel, plot.w), plot.x, CHART_HEIGHT - 16);
    if (chart.yLabel) {
      ctx.save();
      ctx.translate(18, plot.y + plot.h);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(truncate(ctx, chart.yLabel, plot.h), 0, 0);
      ctx.restore();
    }
    return canvas.encode('png');
  }

  private legend(ctx: SKRSContext2D, chart: ChartData): void {
    ctx.font = `13px ${CHART_FONT_FAMILY}, sans-serif`;
    let x = CHART_PADDING;
    chart.series.forEach((series, i) => {
      ctx.fillStyle = CHART_THEME.series[i % CHART_THEME.series.length];
      ctx.fillRect(x, 58, 12, 12);
      ctx.fillStyle = CHART_THEME.text;
      const text = truncate(ctx, series.name, 180);
      ctx.fillText(text, x + 18, 69);
      x += ctx.measureText(text).width + 40;
    });
  }

  private yAxis(ctx: SKRSContext2D, plot: Plot, min: number, max: number): (v: number) => number {
    const scale = niceScale(min, max);
    const toY = (v: number) => plot.y + plot.h - ((v - scale.min) / (scale.max - scale.min)) * plot.h;
    ctx.font = `12px ${CHART_FONT_FAMILY}, sans-serif`;
    ctx.textAlign = 'right';
    for (let v = scale.min; v <= scale.max + scale.step / 2; v += scale.step) {
      const y = toY(v);
      ctx.strokeStyle = CHART_THEME.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
      ctx.fillStyle = CHART_THEME.muted;
      ctx.fillText(label(v), plot.x - 8, y + 4);
    }
    ctx.textAlign = 'left';
    return toY;
  }

  private categorical(ctx: SKRSContext2D, chart: ChartData, plot: Plot): void {
    const categories = [...new Set(chart.series.flatMap((s) => s.points.map((p) => String(p.x))))];
    const values = chart.series.flatMap((s) => s.points.map((p) => p.y));
    if (categories.length === 0) return this.empty(ctx, plot);
    const toY = this.yAxis(ctx, plot, Math.min(0, ...values), Math.max(0, ...values));
    const band = plot.w / categories.length;
    const histogram = chart.kind === ChartKind.HISTOGRAM;
    chart.series.forEach((series, s) => {
      const color = CHART_THEME.series[s % CHART_THEME.series.length];
      const points = series.points.map((p) => ({ i: categories.indexOf(String(p.x)), y: p.y }));
      if (chart.kind === ChartKind.LINE) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        points.forEach((p, k) => {
          const x = plot.x + band * (p.i + 0.5);
          if (k === 0) ctx.moveTo(x, toY(p.y));
          else ctx.lineTo(x, toY(p.y));
        });
        ctx.stroke();
        ctx.fillStyle = color;
        for (const p of points) {
          ctx.beginPath();
          ctx.arc(plot.x + band * (p.i + 0.5), toY(p.y), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        return;
      }
      const width = histogram ? band - 1 : (band * 0.72) / chart.series.length;
      ctx.fillStyle = color;
      for (const p of points) {
        const x = histogram ? plot.x + band * p.i : plot.x + band * p.i + band * 0.14 + width * s;
        const top = toY(Math.max(0, p.y));
        const bottom = toY(Math.min(0, p.y));
        ctx.fillRect(x, top, Math.max(1, width), Math.max(1, bottom - top));
      }
    });
    this.xCategories(ctx, plot, histogram && chart.categories ? chart.categories : categories, band);
  }

  private xCategories(ctx: SKRSContext2D, plot: Plot, categories: string[], band: number): void {
    ctx.fillStyle = CHART_THEME.muted;
    ctx.font = `12px ${CHART_FONT_FAMILY}, sans-serif`;
    const every = Math.max(1, Math.ceil((categories.length * 70) / plot.w));
    const rotate = band < 70 && every === 1;
    categories.forEach((category, i) => {
      if (i % every !== 0) return;
      const x = plot.x + band * (i + 0.5);
      const y = plot.y + plot.h + 18;
      const text = truncate(ctx, category, rotate ? 90 : band * every - 6);
      if (rotate) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-Math.PI / 5);
        ctx.textAlign = 'right';
        ctx.fillText(text, 0, 0);
        ctx.restore();
      } else {
        ctx.textAlign = 'center';
        ctx.fillText(text, x, y);
        ctx.textAlign = 'left';
      }
    });
  }

  private scatter(ctx: SKRSContext2D, chart: ChartData, plot: Plot): void {
    const points = chart.series.flatMap((s) => s.points.map((p) => ({ x: Number(p.x), y: p.y })));
    if (points.length === 0) return this.empty(ctx, plot);
    const toY = this.yAxis(ctx, plot, Math.min(...points.map((p) => p.y)), Math.max(...points.map((p) => p.y)));
    const xs = niceScale(Math.min(...points.map((p) => p.x)), Math.max(...points.map((p) => p.x)));
    const toX = (v: number) => plot.x + ((v - xs.min) / (xs.max - xs.min)) * plot.w;
    ctx.fillStyle = CHART_THEME.muted;
    ctx.font = `12px ${CHART_FONT_FAMILY}, sans-serif`;
    ctx.textAlign = 'center';
    for (let v = xs.min; v <= xs.max + xs.step / 2; v += xs.step) ctx.fillText(label(v), toX(v), plot.y + plot.h + 18);
    ctx.textAlign = 'left';
    ctx.globalAlpha = 0.7;
    ctx.fillStyle = CHART_THEME.series[0];
    for (const p of points) {
      ctx.beginPath();
      ctx.arc(toX(p.x), toY(p.y), 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private box(ctx: SKRSContext2D, chart: ChartData, plot: Plot): void {
    const boxes = chart.boxes ?? [];
    if (boxes.length === 0) return this.empty(ctx, plot);
    const all = boxes.flatMap((b) => [b.min, b.max, ...b.outliers]);
    const toY = this.yAxis(ctx, plot, Math.min(...all), Math.max(...all));
    const band = plot.w / boxes.length;
    boxes.forEach((b, i) => {
      const cx = plot.x + band * (i + 0.5);
      const half = Math.min(40, band * 0.3);
      ctx.strokeStyle = CHART_THEME.text;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, toY(b.min));
      ctx.lineTo(cx, toY(b.q1));
      ctx.moveTo(cx, toY(b.q3));
      ctx.lineTo(cx, toY(b.max));
      ctx.moveTo(cx - half / 2, toY(b.min));
      ctx.lineTo(cx + half / 2, toY(b.min));
      ctx.moveTo(cx - half / 2, toY(b.max));
      ctx.lineTo(cx + half / 2, toY(b.max));
      ctx.stroke();
      ctx.fillStyle = CHART_THEME.series[0];
      ctx.fillRect(cx - half, toY(b.q3), half * 2, Math.max(1, toY(b.q1) - toY(b.q3)));
      ctx.strokeStyle = CHART_THEME.background;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - half, toY(b.median));
      ctx.lineTo(cx + half, toY(b.median));
      ctx.stroke();
      ctx.fillStyle = CHART_THEME.series[1];
      for (const o of b.outliers) {
        ctx.beginPath();
        ctx.arc(cx, toY(o), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    this.xCategories(ctx, plot, boxes.map((b) => b.label), band);
  }

  private empty(ctx: SKRSContext2D, plot: Plot): void {
    ctx.fillStyle = CHART_THEME.muted;
    ctx.font = `16px ${CHART_FONT_FAMILY}, sans-serif`;
    ctx.fillText('Không có dữ liệu để vẽ', plot.x + plot.w / 2 - 90, plot.y + plot.h / 2);
  }
}
