import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APIConnectionTimeoutError } from 'openai';
import { buildApp } from './app.ts';
import { Risk, parseImagePayload } from './schema.ts';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const risk = (bbox: number[]) => ({
  id: 'x', category: 'identity', title: 'ID card', description: 'An ID card is visible.',
  severity: 'high', confidence: 'high', bbox, recommendation: 'Redact it.',
});
const fakeClient = (impl: () => Promise<unknown>) => ({ responses: { parse: impl } }) as any;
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

test('valid risks are returned with fresh ids; impossible boxes are dropped', async () => {
  const app = buildApp(fakeClient(async () => ({
    output_parsed: { risks: [risk([0.1, 0.2, 0.4, 0.6]), risk([0.5, 0.5, 0.2, 0.9]), risk([0.6, 0.1, 0.9, 0.3])] },
  })), 'm');
  const res = await analyze(app, `data:image/png;base64,${PNG_1PX}`);
  assert.equal(res.statusCode, 200);
  const { risks } = res.json();
  assert.deepEqual(risks.map((r: any) => [r.id, r.bbox]), [['risk_1', [0.1, 0.2, 0.4, 0.6]], ['risk_2', [0.6, 0.1, 0.9, 0.3]]]);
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
