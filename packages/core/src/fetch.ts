import { assertPublicUrl } from './net';
import * as cheerio from 'cheerio';
import { sql } from './sql';

export interface Page { url: string; html: string; markdown: string; title: string }
export class HttpError extends Error {
  constructor(public status: number, public url: string) { super(`HTTP ${status} for ${url}`); }
}

export interface PageCache {
  get(url: string, maxAgeMs: number, now: number): Promise<Page | null>;
  put(page: Page, now: number): Promise<void>;
}
export class MemoryPageCache implements PageCache {
  private m = new Map<string, { page: Page; at: number }>();
  async get(url: string, maxAgeMs: number, now: number) {
    const e = this.m.get(url);
    return e && now - e.at < maxAgeMs ? e.page : null;
  }
  async put(page: Page, now: number) { this.m.set(page.url, { page, at: now }); }
}
export class PgPageCache implements PageCache {
  async get(url: string, maxAgeMs: number) {
    const [r] = await sql()<{ html: string; markdown: string; title: string }[]>`
      select html, markdown, title from sources where url = ${url} and fetched_at > now() - ${maxAgeMs / 1000} * interval '1 second'`;
    return r ? { url, html: r.html ?? '', markdown: r.markdown ?? '', title: r.title ?? '' } : null;
  }
  async put(p: Page) {
    let host = '';
    try { host = new URL(p.url).host; } catch { /* keep empty */ }
    // Postgres text cannot hold NUL bytes.
    const clean = (s: string) => s.replace(/\0/g, '');
    // Postgres full-text indexing rejects words over 2047 characters (embedded base64 and the like).
    const noLong = (s: string) => s.replace(/\S{1500,}/g, (w) => w.slice(0, 200));
    await sql()`insert into sources (url, host, title, html, markdown, fetched_at)
      values (${p.url}, ${host}, ${clean(p.title)}, ${clean(p.html)}, ${noLong(clean(p.markdown))}, now())
      on conflict (url) do update set title = excluded.title, html = excluded.html, markdown = excluded.markdown, fetched_at = now()`;
  }
}

export function htmlToMarkdown(html: string): { title: string; markdown: string } {
  const $ = cheerio.load(html);
  const title = ($('title').first().text() || $('h1').first().text()).trim();
  $('script, style, noscript, svg, iframe, nav, footer').remove();
  $('a[href]').each((_, el) => {
    const a = $(el);
    const t = a.text().trim();
    if (t) a.text(`[${t}](${a.attr('href')})`);
  });
  $('h1,h2,h3,h4').each((_, el) => { $(el).prepend('\n\n# '); $(el).append('\n'); });
  $('li').each((_, el) => { $(el).prepend('\n- '); });
  $('p, div, br, tr, section, article').each((_, el) => { $(el).append('\n'); });
  const markdown = $('body').text().replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  return { title, markdown };
}

export interface FetcherDeps {
  fetchImpl?: typeof fetch;
  cache?: PageCache;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  firecrawlKey?: string;
  /** Base URL of a Firecrawl Local server (`firecrawl-local serve`), e.g. http://localhost:3002. */
  firecrawlLocalUrl?: string;
}
const WEEK = 7 * 24 * 3600 * 1000;
const UA = 'RoomsBot/0.1 (hackathon project; public pages only)';

export function createFetcher(deps: FetcherDeps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const cache = deps.cache ?? new PgPageCache();
  const clock = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nextSlot = new Map<string, number>();
  const inflight = new Map<string, Promise<Page>>();

  /** One request per second per host: reserve the next free slot synchronously, then wait for it. */
  async function pace(host: string) {
    const slot = Math.max(clock(), nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + 1000);
    const wait = slot - clock();
    if (wait > 0) await sleep(wait);
  }

  async function plain(url: string): Promise<{ html: string; status: number }> {
    const host = new URL(url).host;
    let last: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await pace(host);
      try {
        // Public hosts only, and every redirect hop is checked the same way (no hops into loopback, link-local or private ranges).
        let cur = url, res: Response | undefined;
        for (let hop = 0; hop < 5; hop++) {
          if (!deps.fetchImpl) await assertPublicUrl(cur);
          res = await fetchImpl(cur, { headers: { 'user-agent': UA, ...(host === 'api.github.com' && process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) }, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
          const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
          if (!loc) break;
          cur = new URL(loc, cur).href;
          res = undefined;
        }
        if (!res) throw new Error('too many redirects');
        if (res.status === 429 || res.status >= 500) {
          last = new HttpError(res.status, url);
          if (attempt < 3) await sleep(1000 * 2 ** (attempt - 1));
          continue;
        }
        if (res.status >= 400) throw new HttpError(res.status, url);
        return { html: await res.text(), status: res.status };
      } catch (e) {
        if (e instanceof HttpError) {
          if (e.status < 500 && e.status !== 429) throw e;
          last = e;
        } else {
          last = e;
          if (attempt < 3) await sleep(1000 * 2 ** (attempt - 1));
        }
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  async function firecrawl(url: string): Promise<Page> {
    const key = deps.firecrawlKey ?? process.env.FIRECRAWL_API_KEY;
    if (!key) throw new Error(`blocked and no FIRECRAWL_API_KEY for ${url}`);
    await pace('api.firecrawl.dev');
    const res = await fetchImpl('https://api.firecrawl.dev/v2/scrape', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url, formats: ['markdown', 'html'] }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new HttpError(res.status, url);
    const j = (await res.json()) as { data?: { html?: string; markdown?: string; metadata?: { title?: string } } };
    return { url, html: j.data?.html ?? '', markdown: j.data?.markdown ?? '', title: j.data?.metadata?.title ?? '' };
  }

  /**
   * Firecrawl Local: the same v2 scrape API, run on this machine (renders JavaScript pages in the local Chrome).
   * It costs no credits, so the swarm may use it too. Returns null when it isn't configured or can't read the page.
   */
  async function firecrawlLocal(url: string): Promise<Page | null> {
    const base = deps.firecrawlLocalUrl ?? process.env.FIRECRAWL_LOCAL_URL;
    if (!base) return null;
    try {
      if (!deps.fetchImpl) await assertPublicUrl(url);
      await pace(new URL(url).host);
      const res = await fetchImpl(`${base.replace(/\/+$/, '')}/v2/scrape`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url, formats: ['markdown', 'html'] }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) return null;
      const j = (await res.json()) as { data?: { html?: string; markdown?: string; metadata?: { title?: string } } };
      const markdown = j.data?.markdown ?? '';
      if (!markdown.trim()) return null;
      return { url, html: j.data?.html ?? '', markdown, title: j.data?.metadata?.title ?? '' };
    } catch {
      return null;
    }
  }

  async function load(url: string, opts: { render?: boolean; now?: number; direct?: boolean }): Promise<Page> {
    const now = opts.now ?? clock();
    const hit = await cache.get(url, WEEK, now);
    if (hit) return hit;
    let page: Page | null = null;
    if (!opts.render) {
      try {
        const { html } = await plain(url);
        const md = htmlToMarkdown(html);
        if (html.length >= 2048 || /^\s*[\[{]/.test(html)) page = { url, html, ...md };
      } catch (e) {
        // Only a block (not a missing page or a rate limit) is worth a rendered fetch.
        if (!(e instanceof HttpError && (e.status === 403 || e.status === 401 || e.status === 451))) throw e;
      }
    }
    // Next, Firecrawl Local on this machine (free), then Firecrawl Cloud.
    if (!page) page = await firecrawlLocal(url);
    // direct: free fetches only (the agent swarm never spends Firecrawl Cloud credits).
    if (!page && opts.direct) throw new Error(`no direct read of ${url}`);
    if (!page) page = await firecrawl(url);
    await cache.put(page, now);
    return page;
  }

  return {
    fetchPage(url: string, opts: { render?: boolean; now?: number; direct?: boolean } = {}): Promise<Page> {
      const existing = inflight.get(url);
      if (existing) return existing;
      const p = load(url, opts).finally(() => inflight.delete(url));
      inflight.set(url, p);
      return p;
    },
  };
}

const shared = createFetcher();
export const fetchPage = (url: string, opts?: { render?: boolean; direct?: boolean }) => shared.fetchPage(url, opts);

// ---------------------------------------------------------------- search

export interface SearchHit { url: string; title: string; snippet: string }
let exaBroken = false;

/** `site:host` tokens in the query become a domain filter. Exa first; Firecrawl search when Exa rejects the key. */
export async function searchWeb(query: string, limit = 8): Promise<SearchHit[]> {
  const exaKey = process.env.EXA_API_KEY;
  if (exaKey && process.env.USE_EXA === "1" && !exaBroken) {
    const domains = [...query.matchAll(/site:(\S+)/g)].map((m) => m[1]);
    const q = query.replace(/site:\S+/g, '').trim();
    const res = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: { 'x-api-key': exaKey, 'content-type': 'application/json' },
      body: JSON.stringify({ query: q, numResults: limit, ...(domains.length ? { includeDomains: domains } : {}), contents: { text: { maxCharacters: 400 } } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) {
      const j = (await res.json()) as { results?: { url: string; title?: string; text?: string }[] };
      return (j.results ?? []).map((r) => ({ url: r.url, title: r.title ?? '', snippet: (r.text ?? '').slice(0, 400) }));
    }
    if (res.status === 401 || res.status === 403) exaBroken = true;
    else throw new Error(`Exa search HTTP ${res.status}`);
  }
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) throw new Error('no working search provider (Exa key rejected, FIRECRAWL_API_KEY unset)');
  const res = await fetch('https://api.firecrawl.dev/v2/search', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, limit }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`Firecrawl search HTTP ${res.status}`);
  const j = (await res.json()) as { data?: { web?: { url: string; title?: string; description?: string }[] } | { url: string; title?: string; description?: string }[] };
  const rows = Array.isArray(j.data) ? j.data : j.data?.web ?? [];
  return rows.map((r) => ({ url: r.url, title: r.title ?? '', snippet: r.description ?? '' }));
}
