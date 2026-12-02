import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_BOX, moveBox, resizeBox } from './boxes.ts';
import type { Bbox } from './redact.ts';

const near = (a: number[], b: number[]) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-9), `${a} != ${b}`);
const box: Bbox = [0.2, 0.3, 0.4, 0.6];

test('moveBox keeps the size and stops at each edge independently', () => {
  near(moveBox(box, 0.1, -0.1), [0.3, 0.2, 0.5, 0.5]);
  near(moveBox(box, 5, 0.05), [0.8, 0.35, 1, 0.65]); // x pinned to the right edge, y still moves
  near(moveBox(box, -5, -5), [0, 0, 0.2, 0.3]);
});

test('resizeBox moves only the dragged edges, clamped to the image', () => {
  near(resizeBox(box, 'se', 0.1, 0.1), [0.2, 0.3, 0.5, 0.7]);
  near(resizeBox(box, 'n', 0.5, -0.1), [0.2, 0.2, 0.4, 0.6]); // edge handle ignores the other axis
  near(resizeBox(box, 'nw', -1, -1), [0, 0, 0.4, 0.6]);
  near(resizeBox(box, 'e', 2, 0), [0.2, 0.3, 1, 0.6]);
});

test('resizeBox never inverts or collapses the box', () => {
  near(resizeBox(box, 'w', 0.9, 0), [0.4 - MIN_BOX, 0.3, 0.4, 0.6]);
  near(resizeBox(box, 's', 0, -0.9), [0.2, 0.3, 0.4, 0.3 + MIN_BOX]);
  const tiny: Bbox = [0.5, 0.5, 0.505, 0.505]; // already under the minimum: kept, not grown or inverted
  near(resizeBox(tiny, 'ne', -1, 1), [0.5, 0.5, 0.505, 0.505]);
});
