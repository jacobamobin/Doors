import OpenAI from 'openai';
import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { gpu } from './gpu';

let _frontier: OpenAI | null = null;
/** OpenRouter client (frontier model). */
export function frontier(): OpenAI {
  if (!_frontier)
    _frontier = new OpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY ?? 'missing', maxRetries: 1, timeout: 90_000 });
  return _frontier;
}

class Semaphore {
  private waiting: (() => void)[] = [];
  private active = 0;
  constructor(private max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.waiting.shift()?.(); }
  }
}
const slots = new Semaphore(16);

let _extractor: { client: OpenAI; model: string; local: boolean } | null = null;
function extractor() {
  if (_extractor) return _extractor;
  const base = process.env.QWEN_BASE_URL;
  // Page text is enriched only on the TELUS GPU. The OpenRouter fallback is off unless explicitly allowed (EXTRACT_ALLOW_OPENROUTER=1).
  if (!base && process.env.EXTRACT_ALLOW_OPENROUTER !== '1') throw new Error('extract: QWEN_BASE_URL is not set (page text is only sent to the TELUS GPU; set EXTRACT_ALLOW_OPENROUTER=1 to allow OpenRouter)');
  _extractor = base
    ? { client: new OpenAI({ baseURL: base, apiKey: process.env.QWEN_API_KEY ?? 'local', maxRetries: 0, timeout: 120_000 }), model: process.env.QWEN_MODEL ?? 'qwen', local: true }
    : { client: new OpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY ?? 'missing', maxRetries: 1, timeout: 120_000 }),
        model: process.env.OPENROUTER_EXTRACT_MODEL ?? 'qwen/qwen3-30b-a3b', local: false };
  return _extractor;
}

function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(t);
}

/** Structured extraction with Qwen. One re-ask on invalid output; no retry loops on transport errors. */
export async function extract<T>(schema: z.ZodType<T>, instruction: string, text: string): Promise<T> {
  const { client, model, local } = extractor();
  const jsonSchema = JSON.stringify(zodToJsonSchema(schema, { $refStrategy: 'none' }));
  const system = `${instruction}\n\nReturn only a JSON object that matches this JSON Schema. Use null for unknown values. Do not invent anything not in the text.\n${jsonSchema}`;
  const user = text.slice(0, 24_000);
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: system }, { role: 'user', content: user },
      ...(problem ? [{ role: 'user' as const, content: `Your last answer was invalid (${problem}). Return corrected JSON only.` }] : []),
    ];
    // On the TELUS GPU the process-wide limiter owns concurrency (structural extraction is the live lane).
    const create = () => client.chat.completions.create({
      model, messages, temperature: 0, response_format: { type: 'json_object' },
      ...(local ? { reasoning_effort: 'none' } : {}),
    } as never);
    const res = local ? await gpu.acquire('live').then(async (release) => { try { return await create(); } finally { release(); } }) : await slots.run(create);
    const content = (res as OpenAI.Chat.ChatCompletion).choices[0]?.message?.content ?? '';
    try {
      const parsed = schema.safeParse(parseJson(content));
      if (parsed.success) return parsed.data;
      problem = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    } catch (e) {
      problem = `not JSON: ${String(e).slice(0, 80)}`;
    }
  }
  throw new Error(`extract: model output did not match the schema (${problem})`);
}
