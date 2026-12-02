import type { Bbox } from './redact.ts';

/** Smallest box a resize may produce, as a fraction of the image on each axis. */
export const MIN_BOX = 0.01;

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Shift by (dx, dy) keeping the size; stops at the image edges on each axis independently. */
export function moveBox([l, t, r, b]: Bbox, dx: number, dy: number): Bbox {
  const w = r - l, h = b - t;
  const nl = clamp(l + dx, 0, 1 - w), nt = clamp(t + dy, 0, 1 - h);
  return [nl, nt, nl + w, nt + h];
}

/**
 * Drag one edge or corner by (dx, dy). Free aspect ratio; edges stop at the image border and can't cross
 * the opposite edge closer than MIN_BOX (or the current size, if the box is already smaller than that).
 */
export function resizeBox([l, t, r, b]: Bbox, handle: Handle, dx: number, dy: number): Bbox {
  const minW = Math.min(MIN_BOX, r - l), minH = Math.min(MIN_BOX, b - t);
  if (handle.includes('w')) l = clamp(l + dx, 0, r - minW);
  if (handle.includes('e')) r = clamp(r + dx, l + minW, 1);
  if (handle.includes('n')) t = clamp(t + dy, 0, b - minH);
  if (handle.includes('s')) b = clamp(b + dy, t + minH, 1);
  return [l, t, r, b];
}

export const sameBox = (a: Bbox, b: Bbox) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

export const HANDLE_CURSOR: Record<Handle, string> = {
  n: 'cursor-ns-resize', s: 'cursor-ns-resize', e: 'cursor-ew-resize', w: 'cursor-ew-resize',
  nw: 'cursor-nwse-resize', se: 'cursor-nwse-resize', ne: 'cursor-nesw-resize', sw: 'cursor-nesw-resize',
};
