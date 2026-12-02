export type Bbox = [left: number, top: number, right: number, bottom: number];
type Rect = { x: number; y: number; width: number; height: number };

/** Padding added on every side, as a fraction of the image's shorter side. */
export const DEFAULT_PADDING = 0.01;

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

/**
 * Normalized bbox -> integer pixel rect, padded and clamped to the image.
 * Rounds outward (floor/ceil) so partial pixels at the edges are always covered.
 * Returns null when nothing is left after clamping.
 */
export function toPixelRect([l, t, r, b]: Bbox, width: number, height: number, padding = DEFAULT_PADDING): Rect | null {
  const pad = padding * Math.min(width, height);
  const x0 = Math.floor(clamp(l * width - pad, width));
  const y0 = Math.floor(clamp(t * height - pad, height));
  const x1 = Math.ceil(clamp(r * width + pad, width));
  const y1 = Math.ceil(clamp(b * height + pad, height));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** Effect strengths, 1 (light) to 10 (heavy). Scaled to the image so results look the same at any resolution. */
export interface Strength {
  blur: number;
  pixelate: number;
}
export const DEFAULT_STRENGTH: Strength = { blur: 6, pixelate: 6 };
export const blurRadius = (level: number, w: number, h: number) => Math.max(2, Math.round(level * 0.004 * Math.min(w, h)));
export const pixelBlock = (level: number, w: number, h: number) => Math.max(4, Math.round(level * 0.006 * Math.min(w, h)));

type Effect = (ctx: CanvasRenderingContext2D, rect: Rect, strength: Strength) => void;

function scratch(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, width);
  c.height = Math.max(1, height);
  return c;
}

/** Mosaic: average each block (smooth downscale), then scale back up without smoothing so blocks stay hard-edged. */
function pixelateRegion(ctx: CanvasRenderingContext2D, r: Rect, block: number) {
  const cols = Math.ceil(r.width / block), rows = Math.ceil(r.height / block);
  const small = scratch(cols, rows);
  // alpha:false: smoothing samples past the image edge as transparent; a translucent mosaic would let the original show through.
  const sctx = small.getContext('2d', { alpha: false })!;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(ctx.canvas, r.x, r.y, r.width, r.height, 0, 0, cols, rows);
  ctx.imageSmoothingEnabled = false;
  // Exact block-sized cells; the caller's clip trims the overhang.
  ctx.drawImage(small, 0, 0, cols, rows, r.x, r.y, cols * block, rows * block);
  ctx.imageSmoothingEnabled = true;
}

/**
 * The effect registry. Each effect reads the canvas as it currently is and paints only inside rect
 * (callers clip). To add a method (e.g. Smart Fill), add an entry here and to METHODS.
 */
const EFFECTS: Record<RedactionMethod, Effect> = {
  blackout(ctx, r) {
    ctx.fillStyle = '#000';
    ctx.fillRect(r.x, r.y, r.width, r.height);
  },
  pixelate(ctx, r, s) {
    pixelateRegion(ctx, r, pixelBlock(s.pixelate, ctx.canvas.width, ctx.canvas.height));
  },
  blur(ctx, r, s) {
    const radius = blurRadius(s.blur, ctx.canvas.width, ctx.canvas.height);
    // Opaque coarse base first: canvas blur turns transparent near image edges, and without this
    // base the original pixels underneath would show through there.
    pixelateRegion(ctx, r, Math.max(2, Math.round(radius / 2)));
    // Then a true Gaussian blur of the surrounding area, clipped to rect (where ctx.filter is supported).
    const m = radius * 2;
    const sx = Math.max(0, r.x - m), sy = Math.max(0, r.y - m);
    const sw = Math.min(ctx.canvas.width, r.x + r.width + m) - sx, sh = Math.min(ctx.canvas.height, r.y + r.height + m) - sy;
    const snap = scratch(sw, sh);
    snap.getContext('2d')!.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    ctx.filter = `blur(${radius}px)`;
    // Unsupported browsers leave filter undefined or 'none'; drawing then would paste the unblurred snapshot back.
    if (typeof ctx.filter === 'string' && ctx.filter.startsWith('blur')) ctx.drawImage(snap, sx, sy);
    ctx.filter = 'none';
  },
};

export const METHODS = {
  blackout: { label: 'Blackout', opaque: true },
  blur: { label: 'Blur', opaque: false },
  pixelate: { label: 'Pixelate', opaque: false },
} as const;
export type RedactionMethod = keyof typeof METHODS;
export const METHOD_IDS = Object.keys(METHODS) as RedactionMethod[];

/** Weakest first, opaque last: where regions overlap, effects stack and blackout always ends on top. */
const ORDER: RedactionMethod[] = ['pixelate', 'blur', 'blackout'];

export interface Redaction {
  bbox: Bbox;
  method: RedactionMethod;
}

/** Paints source at its native size onto canvas, then each redaction inside its box. The source is never modified. */
export function drawRedacted(
  canvas: HTMLCanvasElement,
  source: ImageBitmap,
  redactions: Redaction[],
  padding = DEFAULT_PADDING,
  strength: Strength = DEFAULT_STRENGTH,
) {
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d')!;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(source, 0, 0);
  const sorted = [...redactions].sort((a, b) => ORDER.indexOf(a.method) - ORDER.indexOf(b.method));
  for (const { bbox, method } of sorted) {
    const r = toPixelRect(bbox, source.width, source.height, padding);
    if (!r) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.width, r.height);
    ctx.clip();
    EFFECTS[method](ctx, r, strength);
    ctx.restore();
  }
}

/** Fresh encode of the canvas pixels: the browser writes no EXIF/GPS from the original file. */
export function exportCanvas(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg') {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not export the image.'))), type, 0.92),
  );
}
