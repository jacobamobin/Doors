import { describe, expect, it } from 'vitest';
import { createFetcher, MemoryPageCache } from './fetch';

const BLOCKED = new Response('no', { status: 403 });
const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });

function setup(local: (body: { url: string }) => Response, withLocal = true) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const u = String(input);
    calls.push(u);
    if (u.startsWith('http://local:3002/v2/scrape')) return local(JSON.parse(String(init?.body)));
    if (u.startsWith('https://api.firecrawl.dev/v2/scrape')) return json({ data: { markdown: '# cloud', html: '<h1>cloud</h1>', metadata: { title: 'Cloud' } } });
    return BLOCKED.clone();
  }) as typeof fetch;
  const f = createFetcher({ fetchImpl, cache: new MemoryPageCache(), sleep: async () => {}, firecrawlKey: 'k', firecrawlLocalUrl: withLocal ? 'http://local:3002/' : undefined });
  return { f, calls };
}

describe('Firecrawl Local', () => {
  it('reads a blocked page through Firecrawl Local before the cloud', async () => {
    const { f, calls } = setup((b) => json({ data: { markdown: `# local ${b.url}`, html: '<h1>local</h1>', metadata: { title: 'Local' } } }));
    const p = await f.fetchPage('https://example.com/a');
    expect(p.markdown).toBe('# local https://example.com/a');
    expect(calls.some((c) => c.includes('api.firecrawl.dev'))).toBe(false);
  });

  it('lets the swarm (direct) use Firecrawl Local, since it costs no credits', async () => {
    const { f } = setup(() => json({ data: { markdown: '# local', html: '' } }));
    await expect(f.fetchPage('https://example.com/b', { direct: true })).resolves.toMatchObject({ markdown: '# local' });
  });

  it('falls back to Firecrawl Cloud when Local fails or returns nothing', async () => {
    const { f, calls } = setup(() => json({ data: { markdown: '  ' } }));
    const p = await f.fetchPage('https://example.com/c');
    expect(p.markdown).toBe('# cloud');
    expect(calls.filter((c) => c.includes('local:3002'))).toHaveLength(1);
  });

  it('never spends cloud credits for the swarm when Local fails', async () => {
    const { f, calls } = setup(() => new Response('down', { status: 502 }));
    await expect(f.fetchPage('https://example.com/d', { direct: true })).rejects.toThrow(/no direct read/);
    expect(calls.some((c) => c.includes('api.firecrawl.dev'))).toBe(false);
  });

  it('skips Local entirely when no URL is configured', async () => {
    const { f, calls } = setup(() => json({}), false);
    await f.fetchPage('https://example.com/e');
    expect(calls.some((c) => c.includes('local:3002'))).toBe(false);
  });
});
