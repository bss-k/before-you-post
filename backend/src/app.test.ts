import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APIConnectionTimeoutError } from 'openai';
import { buildApp } from './app.ts';
import { Risk, imageSize, normalizeBbox, parseImagePayload } from './schema.ts';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const risk = (bbox: number[]) => ({
  id: 'x', category: 'identity', title: 'ID card', description: 'An ID card is visible.',
  mayReveal: 'May reveal identity.', severity: 'high', confidence: 'high', bbox, recommendation: 'Redact it.',
});
const fakeClient = (impl: (params?: any) => Promise<unknown>) => ({ responses: { parse: impl } }) as any;
const analyze = (app: ReturnType<typeof buildApp>, image: unknown) =>
  app.inject({ method: 'POST', url: '/api/analyze', payload: { image } });

test('parseImagePayload checks magic bytes, not the claimed type', () => {
  assert.ok('dataUrl' in parseImagePayload(PNG_1PX));
  assert.equal((parseImagePayload(`data:image/jpeg;base64,${PNG_1PX}`) as any).dataUrl.slice(0, 15), 'data:image/png;');
  assert.deepEqual(parseImagePayload(Buffer.from('GIF89a....').toString('base64')), { error: 'image must be a JPEG or PNG' });
  assert.ok('error' in parseImagePayload('not base64!'));
  assert.ok('error' in parseImagePayload(undefined));
});

test('Risk bbox must be ordered and within 0-1', () => {
  assert.ok(Risk.safeParse(risk([0.1, 0.2, 0.4, 0.6])).success);
  assert.ok(!Risk.safeParse(risk([0.4, 0.2, 0.1, 0.6])).success); // left > right
  assert.ok(!Risk.safeParse(risk([0.1, 0.6, 0.4, 0.2])).success); // top > bottom
  assert.ok(!Risk.safeParse(risk([0.1, 0.2, 1.2, 0.6])).success); // out of range
  assert.ok(!Risk.safeParse(risk([0.1, 0.2, 0.4])).success); // wrong length
});

test('normalizeBbox repairs overshoot and swapped corners only', () => {
  assert.deepEqual(normalizeBbox([0.4, 0.6, 0.1, 0.2]), [0.1, 0.2, 0.4, 0.6]); // swapped
  assert.deepEqual(normalizeBbox([-0.02, 0.1, 1.03, 0.5]), [0, 0.1, 1, 0.5]); // slight overshoot
  assert.ok(!Risk.safeParse(risk(normalizeBbox([1.2, 0.1, 1.4, 0.3]))).success); // fully outside: still rejected
  assert.deepEqual(normalizeBbox([0.1, 0.2, 0.3]), [0.1, 0.2, 0.3]); // wrong length left for validation to reject
});

test('missing API key returns 503', async () => {
  const res = await analyze(buildApp(null, 'm'), PNG_1PX);
  assert.equal(res.statusCode, 503);
});

test('invalid payload returns 400 without calling the AI', async () => {
  let called = false;
  const app = buildApp(fakeClient(async () => { called = true; }), 'm');
  assert.equal((await analyze(app, 'hello')).statusCode, 400);
  assert.equal(called, false);
});

test('repairs near-miss boxes, drops impossible ones, sorts by severity and renumbers', async () => {
  const app = buildApp(fakeClient(async () => ({
    output_parsed: { risks: [
      { ...risk([0.1, 0.2, 0.4, 0.6]), severity: 'low' },
      risk([0.5, 0.9, 0.2, 0.5]), // swapped corners: repaired
      risk([1.2, 0.1, 1.4, 0.3]), // entirely outside the image: dropped
      { ...risk([0.6, 0.1, 0.9, 0.3]), severity: 'medium' },
    ] },
  })), 'm');
  const res = await analyze(app, `data:image/png;base64,${PNG_1PX}`);
  assert.equal(res.statusCode, 200);
  const { risks } = res.json();
  assert.deepEqual(risks.map((r: any) => [r.id, r.severity, r.bbox]), [
    ['risk_1', 'high', [0.2, 0.5, 0.5, 0.9]],
    ['risk_2', 'medium', [0.6, 0.1, 0.9, 0.3]],
    ['risk_3', 'low', [0.1, 0.2, 0.4, 0.6]],
  ]);
});

test('flags large boxes for review and drops low-severity whole-scene boxes', async () => {
  const app = buildApp(fakeClient(async () => ({
    output_parsed: { risks: [
      risk([0.1, 0.1, 0.3, 0.3]), // small: kept, not flagged
      risk([0, 0, 0.8, 0.6]), // 48% of the image, high severity: kept, flagged
      { ...risk([0, 0, 1, 1]), severity: 'low' }, // whole scene, low: dropped
      risk([0, 0, 1, 0.95]), // whole scene but high (e.g. a document close-up): kept, flagged
    ] },
  })), 'm');
  const { risks } = (await analyze(app, PNG_1PX)).json();
  assert.deepEqual(risks.map((r: any) => [r.bbox, r.largeArea]), [
    [[0.1, 0.1, 0.3, 0.3], false],
    [[0, 0, 0.8, 0.6], true],
    [[0, 0, 1, 0.95], true],
  ]);
});

test('passes reasoning effort only when configured', async () => {
  const seen: any[] = [];
  const client = fakeClient(async (p: any) => { seen.push(p); return { output_parsed: { risks: [] } }; });
  await analyze(buildApp(client, 'm', 'low'), PNG_1PX);
  await analyze(buildApp(client, 'm'), PNG_1PX);
  assert.deepEqual(seen[0].reasoning, { effort: 'low' });
  assert.equal('reasoning' in seen[1], false);
});

test('refusal / malformed output returns 502', async () => {
  const app = buildApp(fakeClient(async () => ({ output_parsed: null })), 'm');
  assert.equal((await analyze(app, PNG_1PX)).statusCode, 502);
});

test('provider timeout returns 504', async () => {
  const app = buildApp(fakeClient(async () => { throw new APIConnectionTimeoutError(); }), 'm');
  const res = await analyze(app, PNG_1PX);
  assert.equal(res.statusCode, 504);
  assert.match(res.json().error, /timed out/);
});

/** PNG signature + IHDR with the given size; enough for the magic-byte and size checks. */
const fakePng = (w: number, h: number) => {
  const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.write('IHDR', 12);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b.toString('base64');
};

test('imageSize reads PNG and JPEG headers', () => {
  assert.deepEqual(imageSize(Buffer.from(fakePng(1536, 1024), 'base64')), { width: 1536, height: 1024 });
  // SOI, an APP0 segment to skip, then SOF0 with height 600, width 800
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0, 0, 0, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { width: 800, height: 600 });
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0])), null); // no frame header
  assert.ok('error' in parseImagePayload(Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString('base64')));
});

test('converts pixel boxes to fractions, clamps them and rejects zero-area boxes', async () => {
  const seen: any[] = [];
  const app = buildApp(fakeClient(async (p: any) => { seen.push(p); return { output_parsed: { risks: [
    risk([100, 50, 300, 150]), // inside: converted
    risk([1500, 900, 1620, 1100]), // overshoots the bottom-right corner: clamped to the edge
    risk([400, 400, 400, 500]), // zero width: dropped
  ] } }; }), 'm');
  const { risks } = (await analyze(app, fakePng(1600, 1000))).json();
  assert.deepEqual(risks.map((r: any) => r.bbox), [[0.0625, 0.05, 0.1875, 0.15], [0.9375, 0.9, 1, 1]]);
  assert.match(seen[0].input[0].content[0].text, /1600 x 1000 pixels/);
  assert.equal(seen[0].input[0].content[1].detail, 'original');
});
