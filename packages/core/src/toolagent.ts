import { gpu, gpuModel, gpuStats, GpuBusy, GpuDown, RAN_ON, retryAfterMs, type GpuLimiter, type Lane } from './gpu';
import { createFetcher, searchWeb, type Page, type PageCache, type SearchHit } from './fetch';
import { sql } from './sql';
import { BrightBudget, brightPlatformOf } from './brightdata';
import { readSocialProfile } from './socialstore';
import { classifyLink } from './profiles';
import { storeProfilePage } from './profilestore';
import { quoteInPage, namedIn, linksIn, scoutable, cleanQuote, TIE_TYPES, type TieType } from './agentroles';

/**
 * Tool-using agents on the TELUS GPU (docs/swarm.md). Each agent has a goal, at most 6 tool calls and a time budget.
 * Tools: search_web, fetch_page, read_stored, list_links, save_finding. Findings are checked in code (the quote must be on a page this
 * agent read, and name the people in it) and then by a verifier call before anything is written.
 */

/** Firecrawl credits per paid call: a search (up to 10 results) costs 2, a scrape 1. */
export const CREDITS = { search: 2, scrape: 1 };

/**
 * Paces paid calls so a credit budget lasts until a given time: a bucket that fills at min(maxPerMin, remaining / minutes left) and holds
 * at most `burst` credits. `sync` raises the used count to what the provider's balance says (every process on the key counts).
 */
export class CreditPacer {
  used = 0; private bucket: number; private last: number;
  constructor(public o: { credits: number; until: number; maxPerMin: number; burst?: number; now?: () => number }) {
    this.last = (o.now ?? Date.now)(); this.bucket = Math.min(o.burst ?? 20, o.maxPerMin);
  }
  private get now() { return (this.o.now ?? Date.now)(); }
  /** Credits per minute the pacer allows right now. */
  rate(): number {
    const left = Math.max(0, this.o.credits - this.used), mins = Math.max(1, (this.o.until - this.now) / 60_000);
    return Math.min(this.o.maxPerMin, left / mins);
  }
  private fill() { const t = this.now; this.bucket = Math.min(this.o.burst ?? 20, this.bucket + (this.rate() * (t - this.last)) / 60_000); this.last = t; }
  can(cost: number): boolean { this.fill(); return this.used + cost <= this.o.credits && this.bucket >= cost; }
  take(cost: number) { this.fill(); this.bucket -= cost; this.used += cost; }
  sync(usedKeyWide: number) { if (usedKeyWide > this.used) { this.bucket -= usedKeyWide - this.used; this.used = usedKeyWide; } }
}

/** Spend guards for one run (and, shared, for a night). Hard caps enforced here, before every paid call; an optional pacer spreads them out. */
export class SpendGuard {
  searches = 0; scrapes = 0; exaUsd = 0; cachedSearches = 0; heldSearches = 0;
  constructor(public caps: { searches: number; scrapes: number; exaUsd: number }, private parent?: SpendGuard, public pacer?: CreditPacer) {}
  canSearch(): boolean { return this.searches < this.caps.searches && (this.pacer?.can(CREDITS.search) ?? true) && (this.parent?.canSearch() ?? true); }
  canScrape(): boolean { return this.scrapes < this.caps.scrapes && (this.pacer?.can(CREDITS.scrape) ?? true) && (this.parent?.canScrape() ?? true); }
  search() { this.searches++; this.pacer?.take(CREDITS.search); if (process.env.USE_EXA === '1' && process.env.EXA_API_KEY) this.exaUsd += 0.005; this.parent?.search(); }
  scrape() { this.scrapes++; this.pacer?.take(CREDITS.scrape); this.parent?.scrape(); }
}

// ---------------------------------------------------------------- search cache (search_cache: the same query is never paid for twice)
const searchMem = new Map<string, Promise<SearchHit[] | null>>();
export const searchKey = (q: string) => `agent:${q.toLowerCase().replace(/["']/g, '').replace(/\s+/g, ' ').trim()}`;
/** Stored results for a query (any process, any earlier pass), or null. */
export async function cachedSearch(query: string): Promise<SearchHit[] | null> {
  const k = searchKey(query);
  const mem = searchMem.get(k);
  if (mem) return mem;
  const [r] = await sql()`select results from search_cache where query = ${k} and fetched_at > now() - interval '30 days'`;
  return r ? (r.results as SearchHit[]) : null;
}
/** One paid search, shared by every agent asking the same query at once, then stored. */
export function paidSearch(query: string): Promise<SearchHit[] | null> {
  const k = searchKey(query);
  const mem = searchMem.get(k);
  if (mem) return mem;
  const p = (async () => {
    const hits = await searchWeb(query, 6);
    await sql()`insert into search_cache (query, results, fetched_at) values (${k}, ${sql().json(hits as never)}, now()) on conflict (query) do update set results = excluded.results, fetched_at = now()`.catch(() => null);
    return hits;
  })();
  searchMem.set(k, p);
  p.catch(() => searchMem.delete(k));
  if (searchMem.size > 20_000) searchMem.delete(searchMem.keys().next().value!);
  return p;
}
export const LIVE_CAPS = { searches: Number(process.env.SWARM_SEARCHES ?? 40), scrapes: Number(process.env.SWARM_SCRAPES ?? 60), exaUsd: 1 };

/** Storage-frugal page cache for agent reads: markdown excerpt only (no HTML), so the swarm does not grow sources with raw bodies. */
class FrugalCache implements PageCache {
  async get(url: string, maxAgeMs: number) {
    const [r] = await sql()<{ title: string; markdown: string }[]>`select title, markdown from sources where url = ${url} and fetched_at > now() - ${maxAgeMs / 1000} * interval '1 second'`;
    return r ? { url, html: '', markdown: r.markdown ?? '', title: r.title ?? '' } : null;
  }
  async put(p: Page) {
    let host = ''; try { host = new URL(p.url).host; } catch { /* keep empty */ }
    const md = p.markdown.replace(/\0/g, '').replace(/\S{1500,}/g, (w) => w.slice(0, 200)).slice(0, 20_000);
    await sql()`insert into sources (url, host, title, html, markdown, fetched_at) values (${p.url}, ${host}, ${p.title.replace(/\0/g, '').slice(0, 300)}, '', ${md}, now())
      on conflict (url) do nothing`;
  }
}
export const agentFetcher = createFetcher({ cache: new FrugalCache() });

export interface ToolStep { tool: string; arg: string; ms: number; bytes: number; ok: boolean; note?: string; callId?: string; tokens?: { in: number; out: number }; cached?: boolean }
export interface Finding {
  kind: 'tie' | 'role' | 'school' | 'event_role' | 'sponsor' | 'project' | 'tag'; subject: string; subject_url?: string | null; object?: string | null; object_url?: string | null;
  relation?: string | null; org?: string | null; quote: string; source: string;
}
export interface AgentEnv {
  lane: Lane; limiter?: GpuLimiter; spend: SpendGuard;
  /** The run's Bright Data budget (LinkedIn, Instagram, TikTok profiles). */
  bright?: BrightBudget;
  /** URLs another agent of this run is fetching or has fetched (a claimed URL is not fetched twice). */
  claims: Map<string, Promise<Page | null>>;
  step(s: ToolStep): void;
  /** A tool call is starting (the fleet view shows it before it ends). */
  stepStart?(s: { callId: string; tool: string; arg: string }): void;
  tokens(p: number, c: number): void;
  /** The goal names stored pages or links to read: searching is held (stored reads and direct fetches cost nothing). */
  hasLead?: boolean;
  /** Checks, verifies and writes one finding; returns a short verdict for the model. */
  save(f: Finding, page: { url: string; title: string; markdown: string }): Promise<string>;
  readStored(id: string): Promise<string>;
  deadline: number;
}

const TOOLS = [
  { type: 'function', function: { name: 'search_web', description: 'Search the public web. Returns up to 6 results (url, title, snippet).', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } },
  { type: 'function', function: { name: 'fetch_page', description: 'Read a public page (stored copy first). Returns its title and text.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
  { type: 'function', function: { name: 'read_stored', description: 'Read what is already stored about a person, project or event by id (person:<id>, event:<id>) or a stored page url.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
  { type: 'function', function: { name: 'list_links', description: 'List the outbound links on a page you have read.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
  { type: 'function', function: { name: 'save_finding', description: `Save one fact stated on a page you read, with a short verbatim quote from that page. kind: tie (two people; relation one of ${TIE_TYPES.join(', ')}), role (subject works at org with relation = job title), school (subject studied at org), event_role (subject is organiser/judge/speaker/mentor/sponsor of the event; relation = that role), project (subject = project name; relation = what it does), tag (subject = person, relation = a skill or topic). Facts without a quote found on the page are rejected.`,
    parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['tie', 'role', 'school', 'event_role', 'sponsor', 'project', 'tag'] }, subject: { type: 'string' }, subject_url: { type: 'string' }, object: { type: 'string' }, object_url: { type: 'string' }, relation: { type: 'string' }, org: { type: 'string' }, quote: { type: 'string' }, source: { type: 'string', description: 'url of the page the quote is from' } }, required: ['kind', 'subject', 'quote', 'source'] } } },
];

const SYSTEM = 'You are one of many small research agents. Work only from public pages you read with your tools; never use outside knowledge. Save each fact you find with save_finding and a short verbatim quote copied exactly from the page (one sentence or line that states the fact; never join pieces). Read the stored pages and the links listed in your goal first: they are free. Searching costs money and is only allowed when your goal lists nothing to read. The team list on a Devpost project page is already read by code: do not save ties from it. You have at most 6 tool calls. Stop with a one-line summary when the goal is met or nothing more is public. Do not fetch social networks or anything behind a login (stored copies of profile pages listed in your goal are fine: read them with read_stored).';

type Msg = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]; tool_call_id?: string };

/** Page text one tool result carries: tight prompts keep each call short (more calls inside the same GPU ceiling). */
const PAGE_CHARS = Number(process.env.SWARM_PAGE_CHARS ?? 4000);

async function chat(env: AgentEnv, messages: Msg[], maxTokens = 600): Promise<Msg & { usage?: { in: number; out: number } }> {
  const base = process.env.QWEN_BASE_URL;
  if (!base) throw new GpuDown('QWEN_BASE_URL is not set');
  const lim = env.limiter ?? gpu;
  const release = await lim.acquire(env.lane);
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.QWEN_API_KEY ?? 'local'}` },
      body: JSON.stringify({ model: gpuModel(), temperature: 0, max_tokens: maxTokens, reasoning_effort: 'none', messages, tools: TOOLS, tool_choice: 'auto' }),
      signal: AbortSignal.timeout(Math.max(3000, Math.min(60_000, env.deadline - Date.now() + 15_000))),
    });
  } catch (e) {
    release();
    const n = (e as Error)?.name;
    if (n === 'TimeoutError' || n === 'AbortError') { lim.trouble('agent call timed out'); throw new GpuBusy('timed out'); }
    throw new GpuDown(`unreachable: ${String((e as Error)?.cause ?? e).slice(0, 100)}`);
  }
  if (res.status === 409 || res.status === 429 || res.status >= 500) {
    const body = await res.text().catch(() => '');
    release();
    if (/model_in_use|model.*in use/i.test(body)) lim.clamp(16, 'model_in_use from the endpoint');
    else lim.trouble(`HTTP ${res.status}`, retryAfterMs(res.headers.get('retry-after')));
    gpuStats.busy++;
    throw new GpuBusy(`HTTP ${res.status}`);
  }
  if (!res.ok) { release(); throw new Error(`HTTP ${res.status}`); }
  const j = (await res.json().catch(() => null)) as { model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; choices?: { message?: Msg }[] } | null;
  release();
  lim.ok(Date.now() - t0);
  if (j?.model) gpuStats.model = j.model;
  gpuStats.calls++; gpuStats.promptTokens += j?.usage?.prompt_tokens ?? 0; gpuStats.completionTokens += j?.usage?.completion_tokens ?? 0;
  env.tokens(j?.usage?.prompt_tokens ?? 0, j?.usage?.completion_tokens ?? 0);
  return { ...(j?.choices?.[0]?.message ?? { role: 'assistant', content: '' }), usage: { in: j?.usage?.prompt_tokens ?? 0, out: j?.usage?.completion_tokens ?? 0 } };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(${s.length - n} more characters)` : s);

/** Runs one goal to completion. Returns the pages it read and its last line. Throws GpuDown when the endpoint is gone. */
export async function runToolAgent(goal: string, context: string, env: AgentEnv, maxSteps = 6, preread: { url: string; title: string; markdown: string }[] = []): Promise<{ summary: string; pages: number; steps: number; saved: number }> {
  const read = new Map<string, { url: string; title: string; markdown: string }>(preread.map((p) => [p.url, p]));
  const messages: Msg[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Goal: ${goal}\n\n${context}` }];
  let steps = 0, saved = 0, summary = '';
  const fetchOne = async (url: string): Promise<Page | null> => {
    const claimed = env.claims.get(url);
    if (claimed) return claimed;
    const p = (async () => {
      try { return await agentFetcher.fetchPage(url, { direct: true }); } catch { /* blocked or short: a scrape if the budget allows */ }
      if (!env.spend.canScrape()) return null;
      env.spend.scrape();
      try { return await agentFetcher.fetchPage(url); } catch { return null; }
    })();
    env.claims.set(url, p);
    return p;
  };
  let searched = 0;
  while (steps < maxSteps && Date.now() < env.deadline) {
    const { usage: callUsage, ...msg } = await chat(env, messages);
    // The model call's tokens go on the first tool call it asked for (not repeated on the others).
    let usage: { in: number; out: number } | undefined = callUsage;
    const calls = msg.tool_calls ?? [];
    messages.push({ role: 'assistant', content: msg.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) { summary = (msg.content ?? '').trim().slice(0, 200); break; }
    for (const c of calls) {
      if (steps >= maxSteps) { messages.push({ role: 'tool', tool_call_id: c.id, content: 'Step budget used up.' }); continue; }
      // At the deadline nothing new starts: remaining tool calls are answered without running.
      if (Date.now() > env.deadline) { messages.push({ role: 'tool', tool_call_id: c.id, content: 'Time is up.' }); continue; }
      steps++;
      let args: Record<string, string> = {};
      try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* bad args */ }
      const t0 = Date.now();
      let out = '', ok = true, note: string | undefined;
      const arg = String(args.query ?? args.url ?? args.id ?? args.kind ?? '').slice(0, 200);
      const callId = `${c.id || 'c'}-${steps}`;
      let cached: boolean | undefined;
      env.stepStart?.({ callId, tool: c.function.name, arg });
      try {
        switch (c.function.name) {
          case 'search_web': {
            const q = String(args.query ?? '').slice(0, 200);
            // Stored results first (any agent, any pass): free. A paid search only when the goal gave nothing to read, once per agent, within the pace.
            let hits = await cachedSearch(q);
            cached = !!hits;
            if (hits) env.spend.cachedSearches++;
            else if (env.hasLead) { env.spend.heldSearches++; out = 'Search held: read the stored pages and links in your goal first (they cost nothing).'; ok = false; break; }
            else if (searched >= 1) { env.spend.heldSearches++; out = 'One search per task: read the results you have.'; ok = false; break; }
            else if (!env.spend.canSearch()) { env.spend.heldSearches++; out = 'Search budget is used up for now; use stored pages.'; ok = false; break; }
            else { env.spend.search(); searched++; hits = await paidSearch(q); }
            out = (hits ?? []).filter((h) => scoutable(h.url) || /devpost\.com|github\.com|luma\.com|lu\.ma/.test(h.url)).map((h) => `${h.url}\n${h.title}\n${h.snippet.slice(0, 200)}`).join('\n\n') || 'No results.';
            break;
          }
          case 'fetch_page': {
            const url = String(args.url ?? '');
            const social = brightPlatformOf(url);
            if (social) {
              // A LinkedIn, Instagram or TikTok profile: only one a page tied to the person links to (person_links), read through Bright Data.
              const canon = classifyLink(url)?.url ?? url;
              const [tied] = await sql()`select 1 from person_links where url = ${canon} limit 1`;
              if (!tied) { out = 'Not allowed: a social profile is read only when a page tied to the person links to it.'; ok = false; break; }
              const [had] = await sql()`select title, markdown from sources where url = ${canon} and fetched_at > now() - interval '14 days' and length(coalesce(markdown, '')) > 200`;
              let pg: { url: string; title: string; markdown: string } | null = had ? { url: canon, title: had.title ?? '', markdown: had.markdown ?? '' } : null;
              cached = !!had;
              if (!pg) {
                if (!env.bright?.can()) { out = 'Blocked: no Bright Data budget left for this session.'; ok = false; break; }
                // Stores the profile text, its summary (people.social) and the person's own recent posts.
                const so = await readSocialProfile(canon, { budget: env.bright, process: 'worker' });
                const r = so.result;
                if (so.status !== 'ok' || r?.status !== 'ok') { out = `Blocked: ${so.status === 'ok' ? 'no data' : so.reason}. Nothing stored.`; ok = false; note = out.slice(0, 80); break; }
                pg = { url: canon, title: r.page.title, markdown: r.page.markdown };
              }
              read.set(canon, pg); read.set(url, pg);
              out = `${pg.title}\n${canon}\n\n${clip(pg.markdown, PAGE_CHARS)}`;
              break;
            }
            if (!/^https?:\/\//.test(url) || (!scoutable(url) && !/devpost\.com|github\.com|luma\.com|lu\.ma/.test(url))) { out = 'Not allowed: social networks, login walls and non-public pages are off limits.'; ok = false; break; }
            const p = await fetchOne(url);
            if (!p) { out = 'Could not read that page.'; ok = false; break; }
            read.set(p.url, { url: p.url, title: p.title, markdown: p.markdown }); read.set(url, read.get(p.url)!);
            out = `${p.title}\n${p.url}\n\n${clip(p.markdown, PAGE_CHARS)}`;
            break;
          }
          case 'read_stored': {
            const id = String(args.id ?? '');
            if (/^https?:\/\//.test(id)) {
              const [r] = await sql()`select title, markdown from sources where url = ${id}`;
              if (r) { read.set(id, { url: id, title: r.title ?? '', markdown: r.markdown ?? '' }); out = `${r.title}\n${id}\n\n${clip(r.markdown ?? '', PAGE_CHARS)}`; } else { out = 'Not stored.'; ok = false; }
            } else out = await env.readStored(id);
            break;
          }
          case 'list_links': {
            const p = read.get(String(args.url ?? ''));
            out = p ? linksIn(p.markdown).filter(scoutable).slice(0, 40).join('\n') || 'No outbound links.' : 'Read the page first.';
            break;
          }
          case 'save_finding': {
            const f = args as unknown as Finding;
            const page = read.get(String(f.source ?? '')) ?? [...read.values()].find((p) => quoteInPage(f.quote, p.markdown));
            if (!page) { out = 'Rejected: the source must be a page you read in this task.'; ok = false; break; }
            out = await env.save({ ...f, source: page.url }, page);
            ok = out.startsWith('Saved');
            if (ok) saved++;
            note = out.slice(0, 80);
            break;
          }
          default: out = 'Unknown tool.'; ok = false;
        }
      } catch (e) { out = `Tool failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`; ok = false; note = out.slice(0, 80); }
      env.step({ tool: c.function.name, arg, ms: Date.now() - t0, bytes: out.length, ok, callId, ...(usage ? { tokens: usage } : {}), ...(cached != null ? { cached } : {}), ...(note ? { note } : {}) });
      messages.push({ role: 'tool', tool_call_id: c.id, content: out });
      usage = undefined;
    }
  }
  return { summary, pages: new Set([...read.values()].map((p) => p.url)).size, steps, saved };
}

/** Checks in code every finding must pass before the verifier sees it. Pure. */
export function precheck(f: Finding, pageText: string, ownPage = false): string | null {
  if (!['tie', 'role', 'school', 'event_role', 'sponsor', 'project', 'tag'].includes(String(f.kind))) return 'unknown kind';
  if (!f.subject || !f.quote) return 'subject and quote are required';
  // A skill tag is a word on the page ("python", "c#"); everything else needs a sentence-length quote.
  if (!quoteInPage(f.quote, pageText, f.kind === 'tag' ? 2 : 12)) return 'the quote is not on that page';
  // On the person's own profile page the page itself names them; elsewhere the quote must.
  if ((f.kind === 'tie' || f.kind === 'event_role' || ((f.kind === 'role' || f.kind === 'school') && !ownPage)) && !namedIn(f.subject, f.quote)) return `the quote does not name ${f.subject}`;
  if (f.kind === 'tie' && (!f.object || !namedIn(f.object, f.quote))) return 'the quote does not name the second person';
  if (f.kind === 'tie' && !(TIE_TYPES as readonly string[]).includes(String(f.relation))) return 'unknown tie type';
  return null;
}
/** Findings code already has from the parsers: a Devpost project's team list. Skipped without counting as a rejection. */
export function alreadyParsed(f: Finding, url: string): string | null {
  if (f.kind === 'tie' && /^https?:\/\/devpost\.com\/software\//i.test(url)) return 'Not needed: the team on a Devpost project page is already read by code.';
  return null;
}
export const asTie = (r: string | null | undefined): TieType => ((TIE_TYPES as readonly string[]).includes(String(r)) ? r : 'built_together') as TieType;
