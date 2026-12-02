import OpenAI from 'openai';
import { buildApp } from './app.ts';

const PORT = Number(process.env.PORT ?? 8787);
const MODEL = process.env.OPENAI_MODEL || 'gpt-5.5';
const apiKey = process.env.OPENAI_API_KEY;

if (!apiKey) console.warn('OPENAI_API_KEY is not set: /api/analyze will return 503. Add it to backend/.env.');
const client = apiKey ? new OpenAI({ apiKey, timeout: 50_000, maxRetries: 1 }) : null;

await buildApp(client, MODEL).listen({ port: PORT });
console.log(`API listening on http://localhost:${PORT} (model ${MODEL})`);
