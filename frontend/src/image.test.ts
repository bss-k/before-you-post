import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_FILE_BYTES, fitWithin, validateFile } from './image.ts';

const file = (name: string, type: string, size = 100) => new File([new Uint8Array(size)], name, { type });

test('validateFile accepts JPEG and PNG', () => {
  assert.equal(validateFile(file('a.jpg', 'image/jpeg')), null);
  assert.equal(validateFile(file('a.png', 'image/png')), null);
  assert.equal(validateFile(file('a.JPEG', '')), null); // empty MIME falls back to extension
});

test('validateFile rejects other types, empty and oversized files', () => {
  assert.match(validateFile(file('a.gif', 'image/gif'))!, /Only JPEG and PNG/);
  assert.match(validateFile(file('a.png', 'text/plain'))!, /Only JPEG and PNG/);
  assert.match(validateFile(file('a.png', 'image/png', 0))!, /empty/);
  assert.match(validateFile(file('a.png', 'image/png', MAX_FILE_BYTES + 1))!, /larger than 10 MB/);
});

test('fitWithin scales down only', () => {
  assert.deepEqual(fitWithin(4000, 3000, 2048), { width: 2048, height: 1536 });
  assert.deepEqual(fitWithin(800, 600, 2048), { width: 800, height: 600 });
});
