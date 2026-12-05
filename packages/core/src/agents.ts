import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { sql } from './sql';
import type { Page } from './fetch';
import { agentFetcher, runToolAgent, precheck, asTie, SpendGuard, LIVE_CAPS, type ToolStep, type Finding } from './toolagent';
import { addEdge, upsertPerson } from './db';
import { normName } from './candidates';
import { normCompany, NOT_A_COMPANY, roleFromTitle } from './companies';
import { gpuCall, GpuDown, RAN_ON, gpuModel, type Lane } from './gpu';
import {
  namedIn, cleanQuote, ANSWER_PROMPT, EXTRACTOR, READER_PROMPT, VERIFIER_PROMPT, answerSchema, handleOf, linksIn, pageText, quoteInPage, readerSchema, tieClaim, tieEvidence, TIE_IS_KNOWN, verifierSchema,
  type AgentRole, type StoredPage,
} from './agentroles';
import type { Task } from './frontier';

// ---------------------------------------------------------------- buffered writes (no DB connection is held during a model call)
// Each agent call is a row in jobs (kind agent_<role>, dedupe key agent_<role>:<target>, so a target an agent finished is never read
// again by that role) and, inside a session, a session_jobs link at depth 3 (never part of ready) plus an agent_events line.

export interface AgentData {
  role: AgentRole; slot: number | null; runId: string | null; model: string | null; ranOn: string | null;
  promptTokens: number; completionTokens: number; url: string | null; title: string | null; domain: string | null; recalled: boolean;
  found: Record<string, unknown>; facts: Record<string, unknown>[];
}
type RunRow = { id: string; kind: string; dedupe_key: string; payload: Record<string, unknown>; status: string; locked_at: string; finished_at: string | null; result: unknown; error: string | null; session_id: string | null };
type EventRow = { session_id: string; agent: string; status: string; message: string; url: string | null };
const runBuf = new Map<string, RunRow>();
let evBuf: EventRow[] = [];
let flushing: Promise<void> | null = null;
let timer: NodeJS.Timeout | null = null;
export const AGENT_DEPTH = 3;

export async function flushAgentWrites(): Promise<void> {
  while (flushing) await flushing;
  if (!runBuf.size && !evBuf.length) return;
  const runs = [...runBuf.values()]; runBuf.clear();
  const evs = evBuf; evBuf = [];
  flushing = (async () => {
    const db = sql();
    try {
      if (runs.length) {
        const rows = runs.map(({ session_id: _s, ...r }) => ({ ...r, result: r.result == null ? null : JSON.stringify(r.result), payload: JSON.stringify(r.payload) }));
        const back = await db<{ id: string; dedupe_key: string }[]>`insert into jobs (id, kind, dedupe_key, payload, status, locked_at, finished_at, result, error)
          select x.id::uuid, x.kind, x.dedupe_key, x.payload::jsonb, x.status, x.locked_at::timestamptz, x.finished_at::timestamptz, x.result::jsonb, x.error
          from jsonb_to_recordset(${db.json(rows as never)}) as x(id text, kind text, dedupe_key text, payload text, status text, locked_at text, finished_at text, result text, error text)
          on conflict (dedupe_key) do update set payload = excluded.payload, status = excluded.status, locked_at = excluded.locked_at, finished_at = excluded.finished_at,
            result = excluded.result, error = excluded.error, attempts = 0
          returning id, dedupe_key`;
        const idOf = new Map(back.map((r) => [r.dedupe_key, r.id]));
        const links = runs.filter((r) => r.session_id && idOf.has(r.dedupe_key)).map((r) => ({ session_id: r.session_id!, job_id: idOf.get(r.dedupe_key)!, depth: AGENT_DEPTH, delivering: false }));
        if (links.length) await db`insert into session_jobs ${db(links)} on conflict do nothing`;
      }
      if (evs.length) await db`insert into agent_events ${db(evs as never, 'session_id', 'agent', 'status', 'message', 'url')}`;
    } catch (e) { console.error('agent writes failed', String(e).slice(0, 300)); }
  })();
  try { await flushing; } finally { flushing = null; }
}
function schedule() { if (!timer) timer = setTimeout(() => { timer = null; void flushAgentWrites(); }, 300); }
const putRun = (r: RunRow) => { runBuf.set(r.dedupe_key, r); schedule(); };
const putEvent = (e: EventRow) => { evBuf.push(e); schedule(); };

const hostOf = (u: string | null) => { try { return u ? new URL(u).host.replace(/^www\./, '') : null; } catch { return null; } };

export interface AgentCtx {
  runId: string | null; sessionId: string | null; slot: number | null; lane: Lane;
  /** Tool agents: the run's spend guard, its URL claims (one fetch per URL per run) and its deadline. */
  spend?: SpendGuard; claims?: Map<string, Promise<Page | null>>; deadline?: number;
}
export interface TaskOutcome { followUps: Task[]; found: Record<string, number>; tokens: number }

/** Records one agent call (start, then finish) as a jobs row and, for a session, a session_jobs link and an agent_events line. */
class Recorder {
  row: RunRow; data: AgentData; nodes: { kind: string; id: string }[] = [];
  constructor(private ctx: AgentCtx, role: AgentRole, target: string, unique = false) {
    this.data = { role, slot: ctx.slot, runId: ctx.runId, model: null, ranOn: null, promptTokens: 0, completionTokens: 0, url: null, title: null, domain: null, recalled: true, found: {}, facts: [] };
    const id = randomUUID();
    this.row = { id, kind: `agent_${role}`, dedupe_key: `agent_${role}:${unique ? id : target}`, payload: { role, target, slot: ctx.slot, runId: ctx.runId }, status: 'running',
      locked_at: new Date().toISOString(), finished_at: null, result: null, error: null, session_id: ctx.sessionId };
    putRun(this.row);
  }
  get target() { return String(this.row.payload.target); }
  get tokensUsed() { return this.data.promptTokens + this.data.completionTokens; }
  page(url: string, title: string, recalled: boolean) {
    Object.assign(this.data, { url, title: title.slice(0, 200), domain: hostOf(url), recalled });
    this.row.payload = { ...this.row.payload, url, title: title.slice(0, 120) }; putRun(this.row);
  }
  tokens(p: number, c: number) { this.data.promptTokens += p; this.data.completionTokens += c; this.data.model = gpuModel(); this.data.ranOn = RAN_ON; }
  fact(f: Record<string, unknown>) { this.data.facts.push(f); }
  /** One tool call: kept on the row (last 8, compact) and streamed as a running line for the session's lanes. */
  step(st: ToolStep, goal: string) {
    const steps = [...((this.row.payload.steps as ToolStep[] | undefined) ?? []), st].slice(-8);
    this.row.payload = { ...this.row.payload, goal: goal.slice(0, 160), steps };
    putRun(this.row);
    if (this.ctx.sessionId) putEvent({ session_id: this.ctx.sessionId, agent: this.row.kind, status: 'running',
      message: `Lane ${this.ctx.slot ?? '-'}: ${st.tool} ${st.arg.slice(0, 90)}${st.ok ? '' : ' (no)'}${st.note ? ` · ${st.note}` : ''}`.slice(0, 240),
      url: /^https?:\/\//.test(st.arg) ? st.arg : null });
  }
  node(kind: 'person' | 'event', id: string) { if (!this.nodes.some((n) => n.id === id)) this.nodes.push({ kind, id }); }
  finish(found: Record<string, unknown>, message: string | null, error?: string) {
    this.data.found = found;
    Object.assign(this.row, { status: error ? 'dead' : 'done', finished_at: new Date().toISOString(), error: error?.slice(0, 300) ?? null,
      result: { nodes: this.nodes, next: [], summary: message ?? '', url: this.data.url ?? undefined, data: this.data } });
    putRun(this.row);
    if (this.ctx.sessionId && message) putEvent({ session_id: this.ctx.sessionId, agent: this.row.kind, status: error ? 'failed' : 'done', message: message.slice(0, 300), url: this.data.url });
  }
}

/** One model call recorded on the recorder (tokens come from the response usage, also on schema failures). */
async function call<T>(rec: Recorder, ctx: AgentCtx, schema: z.ZodType<T>, prompt: string, text: string, maxTokens = 900): Promise<T> {
  try {
    const r = await gpuCall(schema, prompt, text, { lane: ctx.lane, maxTokens });
    rec.tokens(r.promptTokens, r.completionTokens);
    return r.value;
  } catch (e) {
    const t = e as { promptTokens?: number; completionTokens?: number };
    if (t.promptTokens) rec.tokens(t.promptTokens, t.completionTokens ?? 0);
    throw e;
  }
}

// ---------------------------------------------------------------- inputs

/** A stored page (recalled), or a free direct read for a page nobody stored yet (never Firecrawl). */
export async function loadPage(url: string): Promise<(StoredPage & { recalled: boolean }) | null> {
  const [r] = await sql()<{ title: string | null; markdown: string | null }[]>`select title, markdown from sources where url = ${url}`;
  if (r && (r.markdown ?? '').length > 200) return { url, title: r.title ?? '', markdown: r.markdown ?? '', recalled: true };
  try {
    const p = await agentFetcher.fetchPage(url, { direct: true });
    return { url, title: p.title, markdown: p.markdown, recalled: false };
  } catch { return null; }
}

/** The person and their own stored pages: Devpost profile, GitHub, and the pages that name them (project pages, events). */
export async function personPages(personId: string, max = 8): Promise<{ name: string; devpost: string | null; github: string | null; pages: StoredPage[] } | null> {
  const db = sql();
  const [p] = await db`select name, devpost, github, site from people where id = ${personId} and not hidden`;
  if (!p) return null;
  const urls = [
    ...(p.devpost ? [`https://devpost.com/${p.devpost}`] : []),
    ...(p.github ? [`https://api.github.com/users/${p.github}`, `https://github.com/${p.github}`] : []),
    ...(p.site ? [p.site as string] : []),
  ];
  const edgeUrls = await db`select distinct source_url from edges where (src_id = ${personId} or dst_id = ${personId}) and not hidden and source_url like 'http%' limit 30`;
  const all = [...new Set([...urls, ...edgeUrls.map((r) => (r.source_url as string).replace(/#.*$/, ''))])];
  const rows = await db<{ url: string; title: string | null; markdown: string | null }[]>`select url, title, markdown from sources where url = any(${all}::text[])`;
  const order = new Map(all.map((u, i) => [u, i]));
  const pages = rows.filter((r) => (r.markdown ?? '').length > 100).sort((a, b) => (order.get(a.url) ?? 99) - (order.get(b.url) ?? 99)).slice(0, max)
    .map((r) => ({ url: r.url, title: r.title ?? '', markdown: (r.markdown ?? '').slice(0, 4000) }));
  return { name: p.name as string, devpost: p.devpost as string | null, github: p.github as string | null, pages };
}

/**
 * A named person on a page resolves only two ways: their own profile link is on that page (Devpost or GitHub handle), or exactly one
 * person with that name is already tied to this page by an earlier edge. Never by name across the whole graph.
 */
export async function resolveOnPage(name: string, profileUrl: string | null, page: StoredPage, pageRaw?: string): Promise<string | null> {
  const db = sql();
  const h = handleOf(profileUrl);
  const text = pageRaw ?? page.markdown;
  if (h && profileUrl && text.toLowerCase().includes(profileUrl.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))) {
    const [hit] = h.devpost
      ? await db`select id from people where lower(devpost) = ${h.devpost.toLowerCase()} and not hidden limit 1`
      : await db`select id from people where lower(github) = ${h.github!.toLowerCase()} and not hidden limit 1`;
    if (hit) return hit.id as string;
    if (name.trim().length < 2) return null;
    return (await upsertPerson({ name: name.trim(), ...h, confidence: 0.8 }, page.url)).id;
  }
  const rows = await db`select distinct p.id, p.name from edges e join people p on p.id in (e.src_id, e.dst_id)
    where e.source_url in (${page.url}, ${page.url + '/'}) and not p.hidden and not e.hidden`;
  const same = rows.filter((r) => normName(r.name as string) === normName(name));
  return same.length === 1 ? (same[0].id as string) : null;
}

async function verify(rec: Recorder, ctx: AgentCtx, claim: string, quote: string): Promise<boolean> {
  const v = new Recorder(ctx, 'verifier', rec.target, true);
  if (rec.data.url) v.page(rec.data.url, rec.data.title ?? '', true);
  v.fact({ claim, quote });
  try {
    const r = await call(v, ctx, verifierSchema, VERIFIER_PROMPT, `Claim: ${claim}\nQuote: "${quote}"`, 30);
    v.finish({ supported: r.supported ? 1 : 0, rejected: r.supported ? 0 : 1 }, null);
    return r.supported;
  } catch (e) { v.finish({}, null, String(e)); if (e instanceof GpuDown) throw e; return false; }
}

type Fact = { kind: string; subject?: string | null; object?: string | null; claim: unknown; quote?: string | null; source: string; verified?: boolean | null; written?: boolean };
/** A finding kept on the agent's own row (extractor qwen-telus, model, source page, quote, verifier verdict). */
function fact(rec: Recorder, f: Fact) {
  f = { ...f, quote: f.quote ? f.quote.slice(0, 400) : f.quote };
  rec.fact({ extractor: EXTRACTOR, model: gpuModel(), kind: f.kind, subject: f.subject ?? null, object: f.object ?? null, claim: f.claim, quote: f.quote ?? null, source: f.source, verified: f.verified ?? null, written: f.written ?? false });
}

async function companyFor(name: string, sourceUrl: string): Promise<string | null> {
  const k = normCompany(name);
  if (!k || k.length < 2 || NOT_A_COMPANY.test(name.trim())) return null;
  const db = sql();
  const [hit] = await db`select id from companies where norm_name = ${k} and not hidden order by employee_count desc, (lat is not null) desc limit 1`;
  if (hit) return hit.id as string;
  const [made] = await db`insert into companies (name, norm_name, source, url) values (${name.trim().slice(0, 120)}, ${k}, 'agent', ${sourceUrl}) on conflict do nothing returning id`;
  if (made) return made.id as string;
  const [again] = await db`select id from companies where norm_name = ${k} limit 1`;
  return (again?.id as string) ?? null;
}

const isEventUrl = (u: string) => /^https?:\/\/(lu\.ma|luma\.com)\//i.test(u) || /^https?:\/\/[a-z0-9-]+\.devpost\.com\/?$/i.test(u);
const isProjectUrl = (u: string) => /^https?:\/\/devpost\.com\/software\//i.test(u);
/** The agent tasks a page gets, by what kind of page it is. */
export function pageTasks(url: string, hop: number, extra: Partial<Task> = {}): Task[] {
  // A Devpost project's team is read by the parser (teammate edges); the reader agent adds what the project is.
  if (isProjectUrl(url)) return [{ role: 'reader', target: url, url, hop, ...extra }];
  if (isEventUrl(url)) return [{ role: 'event', target: url, url, hop, ...extra }];
  return [{ role: 'relationship', target: url, url, hop, ...extra }, { role: 'company', target: url, url, hop, ...extra }];
}
export const personTasks = (personId: string, hop: number, ties = 0): Task[] =>
  (['profile', 'company'] as const).map((role) => ({ role, target: `person:${personId}`, personId, hop, ties }));

// ---------------------------------------------------------------- the roles

/** Runs one task. Throws GpuDown when the endpoint is gone (the run then ends quietly). */
export async function runTask(t: Task, ctx: AgentCtx): Promise<TaskOutcome> {
  const rec = new Recorder(ctx, t.role, t.target);
  const out: TaskOutcome = { followUps: [], found: {}, tokens: 0 };
  try {
    const msg = await ROLE[t.role as keyof typeof ROLE](t, ctx, rec, out);
    out.tokens = rec.tokensUsed;
    rec.finish(out.found, msg);
  } catch (e) {
    out.tokens = rec.tokensUsed;
    rec.finish(out.found, null, String((e as Error)?.message ?? e));
    if (e instanceof GpuDown) throw e;
  }
  return out;
}

type RoleFn = (t: Task, ctx: AgentCtx, rec: Recorder, out: TaskOutcome) => Promise<string | null>;
const titleOf = (p: StoredPage) => (p.title || hostOf(p.url) || p.url).slice(0, 60);

const ROLE: Record<'reader' | 'profile' | 'scout' | 'relationship' | 'company' | 'event', RoleFn> = {
  async reader(t, ctx, rec, out) {
    const page = await loadPage(t.url!); if (!page) throw new Error('page not readable');
    rec.page(page.url, page.title, page.recalled);
    const r = await call(rec, ctx, readerSchema, READER_PROMPT, pageText(page));
    const links = r.links.filter((l) => /^https?:\/\//.test(l.url) && page.markdown.includes(l.url));
    fact(rec, { kind: 'project', claim: { ...r, links }, source: page.url });
    out.found = { tags: r.tags.length, tech: r.tech.length, links: links.length };
    return `Reader agent read ${titleOf(page)}: ${r.tech.length} technologies, ${r.tags.length} tags${r.prizes.length ? `, ${r.prizes.length} prizes` : ''}`;
  },

  // Every other role is a tool-using agent with a goal (search_web, fetch_page, read_stored, list_links, save_finding).
  profile: (t, ctx, rec, out) => toolRole(t, ctx, rec, out),
  company: (t, ctx, rec, out) => toolRole(t, ctx, rec, out),
  event: (t, ctx, rec, out) => toolRole(t, ctx, rec, out),
  relationship: (t, ctx, rec, out) => toolRole(t, ctx, rec, out),
  scout: (t, ctx, rec, out) => toolRole(t, ctx, rec, out),
};

// ---------------------------------------------------------------- tool-using agents

async function goalFor(t: Task): Promise<{ goal: string; context: string; subject: string | null; eventId: string | null; eventName: string | null; ownUrls: Set<string> } | null> {
  const db = sql();
  if (t.personId) {
    const pp = await personPages(t.personId, 8);
    if (!pp) return null;
    const pages = pp.pages.map((p) => `- ${p.url} (${p.title.slice(0, 60)})`).join('\n') || '- none stored';
    const handles = [pp.devpost && `Devpost: https://devpost.com/${pp.devpost}`, pp.github && `GitHub: https://github.com/${pp.github}`].filter(Boolean).join('\n');
    const id = `person:${t.personId}`;
    // The person's own pages: their Devpost and GitHub profiles, their site, and the pages those link to (a portfolio, a personal site).
    const own = pp.pages.filter((p) => handleOf(p.url) || /api\.github\.com\/users\//.test(p.url));
    const ownUrls = new Set([...own.map((p) => p.url), ...own.flatMap((p) => linksIn(p.markdown)), ...(pp.github ? [`https://github.com/${pp.github}`] : [])].map((u) => u.replace(/\/$/, '').toLowerCase()));
    if (t.role === 'company') return { ownUrls, goal: `Find where ${pp.name} works or has worked and where they studied, as stated on public pages about them.`, context: `Person id: ${id}\n${handles}\nStored pages:\n${pages}`, subject: t.personId, eventId: null, eventName: null };
    return { ownUrls, goal: `Find what is public about ${pp.name}'s work (projects, skills) and who they built things with.`, context: `Person id: ${id}\n${handles}\nStored pages:\n${pages}`, subject: t.personId, eventId: null, eventName: null };
  }
  const url = t.url ?? t.target;
  const [ev] = await db`select id, name from events where (url = ${url} or url = ${url.replace(/\/$/, '')} or url = ${url.replace(/\/?$/, '/')}) and merged_into is null limit 1`;
  if (t.role === 'event' || ev) return { ownUrls: new Set(), goal: `Find who organises, judges, speaks at, mentors and sponsors ${ev?.name ?? 'the event'} (${url}).`, context: `Event page: ${url}${ev ? `\nEvent id: event:${ev.id}` : ''}`, subject: null, eventId: (ev?.id as string) ?? null, eventName: (ev?.name as string) ?? null };
  return { ownUrls: new Set(), goal: `Read ${url} and save the ties between named people and the jobs or schools it states for them.`, context: `Page: ${url}`, subject: null, eventId: null, eventName: null };
}

/** What read_stored returns: a person's handles and stored pages, or an event's page. Compact. */
async function readStored(id: string): Promise<string> {
  const m = id.match(/^(person|event):([0-9a-f-]{36})$/i);
  if (!m) return 'Unknown id. Use person:<id>, event:<id> or a stored page url.';
  if (m[1] === 'person') {
    const pp = await personPages(m[2], 6);
    if (!pp) return 'Not found.';
    return [`${pp.name}${pp.devpost ? ` (Devpost ${pp.devpost})` : ''}${pp.github ? ` (GitHub ${pp.github})` : ''}`, ...pp.pages.map((p) => `=== ${p.url}\n${p.markdown.slice(0, 1500)}`)].join('\n\n');
  }
  const [ev] = await sql()`select e.name, e.url, s.markdown from events e left join sources s on s.url = e.url where e.id = ${m[2]}`;
  return ev ? `${ev.name}\n${ev.url}\n\n${String(ev.markdown ?? '').slice(0, 5000)}` : 'Not found.';
}

/** Saves one finding after the code checks and the verifier; writes edges / company_people / sponsors only when verified. */
async function saveFinding(f: Finding, page: StoredPage, g: { subject: string | null; eventId: string | null; eventName: string | null; ownUrls: Set<string> }, t: Task, ctx: AgentCtx, rec: Recorder, out: TaskOutcome): Promise<string> {
  const why = precheck(f, page.markdown, g.ownUrls.has(page.url.replace(/\/$/, '').toLowerCase()));
  if (why) { fact(rec, { kind: f.kind, claim: f, quote: f.quote, source: page.url, verified: false }); out.found.rejected = (out.found.rejected ?? 0) + 1; return `Rejected: ${why}.`; }
  const who = async (name: string, url?: string | null) => (g.subject && t.personId && namedIn(name, (await personPages(t.personId, 1))?.name ?? '') ? g.subject : resolveOnPage(name, url ?? null, page));
  const bump = (k: string) => { out.found[k] = (out.found[k] ?? 0) + 1; };
  switch (f.kind) {
    case 'tie': {
      const [a, b] = [await who(f.subject, f.subject_url), await who(f.object!, f.object_url)];
      if (!a || !b || a === b) { fact(rec, { kind: 'tie', claim: f, quote: f.quote, source: page.url }); return 'Kept as a note: one of the people has no profile link on that page or in the graph, so no tie was added.'; }
      const type = asTie(f.relation);
      const ok = await verify(rec, ctx, tieClaim(f.subject, f.object!, type, f.org ?? null), f.quote);
      const write = ok && TIE_IS_KNOWN[type];
      if (write) await addEdge({ src: { kind: 'person', id: a }, dst: { kind: 'person', id: b }, kind: 'teammate', evidence: tieEvidence(type, f.org ?? null, f.quote), sourceUrl: page.url, confidence: 0.7 });
      fact(rec, { kind: 'tie', subject: a, object: b, claim: { type, org: f.org ?? null, a: f.subject, b: f.object }, quote: f.quote, source: page.url, verified: ok, written: write });
      if (!ok) { bump('rejected'); return 'Rejected by the verifier.'; }
      bump('ties'); rec.node('person', a); rec.node('person', b);
      out.followUps.push(...personTasks(a, t.hop + 1, 1), ...personTasks(b, t.hop + 1, 1));
      return 'Saved: verified tie.';
    }
    case 'role': case 'school': {
      const p = await who(f.subject, f.subject_url);
      const org = f.org ?? f.object;
      if (!p || !org || NOT_A_COMPANY.test(org.trim())) return 'Kept nothing: the person or the organisation is not clear.';
      const claim = f.kind === 'role' ? `${f.subject} ${f.relation ? `is or was ${f.relation} at` : 'works or worked at'} ${org}` : `${f.subject} studies or studied at ${org}`;
      const ok = await verify(rec, ctx, claim, f.quote);
      let companyId: string | null = null;
      if (ok && f.kind === 'role') {
        companyId = await companyFor(org, page.url);
        if (companyId) {
          await sql()`insert into company_people (company_id, person_id, title, role, evidence, source_url) values (${companyId}, ${p}, ${f.relation ?? null}, ${roleFromTitle(f.relation ?? null)}, ${`"${cleanQuote(f.quote)}" (read by an agent)`}, ${page.url}) on conflict do nothing`;
          await sql()`update companies set employee_count = (select count(*) from company_people where company_id = ${companyId}) where id = ${companyId}`;
        }
      }
      fact(rec, { kind: f.kind, subject: p, object: companyId, claim: { org, title: f.relation ?? null }, quote: f.quote, source: page.url, verified: ok, written: !!companyId });
      if (!ok) { bump('rejected'); return 'Rejected by the verifier.'; }
      bump('roles'); rec.node('person', p);
      return `Saved: verified ${f.kind}.`;
    }
    case 'event_role': case 'sponsor': {
      if (!g.eventId) return 'Kept nothing: no event in this task.';
      const role = f.kind === 'sponsor' ? 'sponsor' : String(f.relation ?? '').toLowerCase();
      if (role === 'sponsor') {
        const ok = await verify(rec, ctx, `${f.subject} sponsors ${g.eventName}`, f.quote);
        const cid = ok ? await companyFor(f.subject, page.url) : null;
        if (cid) await sql()`insert into company_sponsors (company_id, event_id) values (${cid}, ${g.eventId}) on conflict do nothing`;
        fact(rec, { kind: 'sponsor', subject: cid, object: g.eventId, claim: { name: f.subject }, quote: f.quote, source: page.url, verified: ok, written: !!cid });
        if (!ok) { bump('rejected'); return 'Rejected by the verifier.'; }
        bump('sponsors'); return 'Saved: verified sponsor.';
      }
      const p = await resolveOnPage(f.subject, f.subject_url ?? null, page);
      if (!p) return 'Kept nothing: that person has no profile link on the page and is not in the graph for it.';
      const r = /organi[sz]/.test(role) ? 'organiser' : /judge/.test(role) ? 'judge' : /speak/.test(role) ? 'speaker' : 'mentor';
      const ok = await verify(rec, ctx, `${f.subject} is a ${r} of ${g.eventName}`, f.quote);
      if (ok) {
        if (r === 'organiser') await addEdge({ src: { kind: 'person', id: p }, dst: { kind: 'event', id: g.eventId }, kind: 'hosted', evidence: `Organised ${g.eventName} (read by an agent): "${cleanQuote(f.quote)}"`, sourceUrl: page.url, confidence: 0.75 });
        else await addEdge({ src: { kind: 'person', id: p }, dst: { kind: 'event', id: g.eventId }, kind: 'role_at', evidence: `${r[0].toUpperCase()}${r.slice(1)} at ${g.eventName} (read by an agent): "${cleanQuote(f.quote)}"`, sourceUrl: page.url, confidence: 0.75 });
      }
      fact(rec, { kind: 'event_person', subject: p, object: g.eventId, claim: { role: r, name: f.subject }, quote: f.quote, source: page.url, verified: ok, written: ok });
      if (!ok) { bump('rejected'); return 'Rejected by the verifier.'; }
      bump('people'); rec.node('person', p); out.followUps.push(...personTasks(p, t.hop + 1));
      return 'Saved: verified event role.';
    }
    default: {
      // project and tag findings are notes with their quote and source; nothing else is written from them.
      fact(rec, { kind: f.kind, subject: g.subject, claim: { subject: f.subject, relation: f.relation ?? null }, quote: f.quote, source: page.url });
      bump(f.kind === 'project' ? 'projects' : 'tags');
      return `Saved: ${f.kind} note.`;
    }
  }
}

async function toolRole(t: Task, ctx: AgentCtx, rec: Recorder, out: TaskOutcome): Promise<string | null> {
  const g = await goalFor(t);
  if (!g) { out.found = {}; return null; }
  // A page task names its page now; a person task shows the last page it read (set by each successful read below).
  if (t.url) rec.page(t.url, g.goal.slice(0, 120), true); else rec.data.title = g.goal.slice(0, 120);
  const env = {
    lane: ctx.lane, spend: ctx.spend ?? new SpendGuard(LIVE_CAPS), claims: ctx.claims ?? new Map(), deadline: ctx.deadline ?? Date.now() + 60_000,
    step: (st: ToolStep) => {
      if (st.ok && /^https?:\/\//.test(st.arg) && (st.tool === 'fetch_page' || st.tool === 'read_stored')) rec.page(st.arg, rec.data.title ?? '', st.tool === 'read_stored');
      rec.step(st, g.goal); out.found.toolCalls = (out.found.toolCalls ?? 0) + 1;
    },
    tokens: (p: number, c: number) => rec.tokens(p, c),
    save: (f: Finding, page: StoredPage) => saveFinding(f, page, g, t, ctx, rec, out),
    readStored,
  };
  const r = await runToolAgent(g.goal, g.context, env);
  out.found.pages = r.pages; out.found.saved = r.saved;
  rec.data.recalled = false;
  return `${t.role[0].toUpperCase()}${t.role.slice(1)} agent (lane ${ctx.slot ?? '-'}): ${r.steps} tool calls, ${r.pages} pages, ${r.saved} findings saved${r.summary ? `. ${r.summary.slice(0, 120)}` : ''}`;
}

// ---------------------------------------------------------------- answer agents (chat's ask_swarm)

export interface SwarmFinding { answer: string; quote: string; url: string; title: string }
/** Fans one question out to up to `width` answer agents over the given pages, time-boxed; keeps only answers whose quote is on the page. */
export async function answerOverPages(question: string, pages: StoredPage[], ctx: AgentCtx, ms = 4000): Promise<{ findings: SwarmFinding[]; agents: number; tokens: number }> {
  let tokens = 0;
  const deadline = Date.now() + ms;
  const results = await Promise.all(pages.map(async (p, i) => {
    const rec = new Recorder({ ...ctx, slot: i + 1 }, 'answer', p.url, true);
    rec.page(p.url, p.title, true);
    try {
      const left = deadline - Date.now();
      if (left < 300) throw new Error('time box');
      const r = await Promise.race([
        call(rec, ctx, answerSchema, ANSWER_PROMPT, `Question: ${question}\n\n${pageText(p, 6000)}`, 200),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('time box')), left)),
      ]);
      tokens += rec.tokensUsed;
      const ok = r.found && !!r.answer && quoteInPage(r.quote, p.markdown);
      rec.finish({ found: ok ? 1 : 0 }, null);
      return ok ? { answer: r.answer!, quote: r.quote!, url: p.url, title: p.title } : null;
    } catch (e) { rec.finish({}, null, String((e as Error)?.message ?? e)); return null; }
  }));
  await flushAgentWrites();
  return { findings: results.filter((x): x is SwarmFinding => !!x), agents: pages.length, tokens };
}
