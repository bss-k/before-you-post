import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPixelRect } from './redact.ts';

test('maps normalized bbox to pixels, rounding outward', () => {
  assert.deepEqual(toPixelRect([0.1, 0.2, 0.4, 0.6], 1000, 500, 0), { x: 100, y: 100, width: 300, height: 200 });
  assert.deepEqual(toPixelRect([0.1001, 0.2001, 0.3999, 0.5999], 1000, 500, 0), { x: 100, y: 100, width: 300, height: 200 });
});

test('adds padding relative to the shorter side', () => {
  // 1% of 500 = 5 px on every side
  assert.deepEqual(toPixelRect([0.1, 0.2, 0.4, 0.6], 1000, 500, 0.01), { x: 95, y: 95, width: 310, height: 210 });
});

test('clamps padded boxes to image bounds', () => {
  assert.deepEqual(toPixelRect([0, 0, 1, 1], 640, 480, 0.05), { x: 0, y: 0, width: 640, height: 480 });
  assert.deepEqual(toPixelRect([0.95, 0.9, 1, 1], 100, 100, 0.1), { x: 85, y: 80, width: 15, height: 20 });
});

test('returns null for boxes with no area inside the image', () => {
  assert.equal(toPixelRect([0.5, 0.5, 0.5, 0.5], 100, 100, 0), null);
});
