import OpenAI from 'openai';
import { buildApp } from './app.ts';

const PORT = Number(process.env.PORT ?? 8787);
const MODEL = process.env.OPENAI_MODEL || 'gpt-5.5';
const apiKey = process.env.OPENAI_API_KEY;
// Low effort measured ~4x faster than the default on staged scenes, with better recall than the old prompt.
// Set OPENAI_REASONING_EFFORT= (empty) for models that don't support reasoning, e.g. gpt-4.1.
const EFFORT = (process.env.OPENAI_REASONING_EFFORT ?? 'low') || undefined;
if (EFFORT && !['low', 'medium', 'high'].includes(EFFORT)) throw new Error('OPENAI_REASONING_EFFORT must be low, medium, high or empty');

if (!apiKey) console.warn('OPENAI_API_KEY is not set: /api/analyze will return 503. Add it to backend/.env.');
const client = apiKey ? new OpenAI({ apiKey, timeout: 50_000, maxRetries: 1 }) : null;

await buildApp(client, MODEL, EFFORT as 'low' | 'medium' | 'high' | undefined).listen({ port: PORT });
console.log(`API listening on http://localhost:${PORT} (model ${MODEL}, reasoning effort ${EFFORT ?? 'off'})`);
