export type Bbox = [left: number, top: number, right: number, bottom: number];

/** Padding added on every side, as a fraction of the image's shorter side. */
export const DEFAULT_PADDING = 0.01;

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

/**
 * Normalized bbox -> integer pixel rect, padded and clamped to the image.
 * Rounds outward (floor/ceil) so partial pixels at the edges are always covered.
 * Returns null when nothing is left after clamping.
 */
export function toPixelRect([l, t, r, b]: Bbox, width: number, height: number, padding = DEFAULT_PADDING) {
  const pad = padding * Math.min(width, height);
  const x0 = Math.floor(clamp(l * width - pad, width));
  const y0 = Math.floor(clamp(t * height - pad, height));
  const x1 = Math.ceil(clamp(r * width + pad, width));
  const y1 = Math.ceil(clamp(b * height + pad, height));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** Paints source at its native size onto canvas, then opaque black over every box. The source is never modified. */
export function drawRedacted(canvas: HTMLCanvasElement, source: ImageBitmap, boxes: Bbox[], padding = DEFAULT_PADDING) {
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d')!;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(source, 0, 0);
  ctx.fillStyle = '#000';
  for (const box of boxes) {
    const r = toPixelRect(box, source.width, source.height, padding);
    if (r) ctx.fillRect(r.x, r.y, r.width, r.height);
  }
}

/** Fresh encode of the canvas pixels: the browser writes no EXIF/GPS from the original file. */
export function exportCanvas(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg') {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not export the image.'))), type, 0.92),
  );
}
