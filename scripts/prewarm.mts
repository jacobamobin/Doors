// Input: a text/CSV file, one person per line: `name[, url1, url2...]` (blank lines and # comments skipped).
// A Devpost or GitHub profile URL anchors the person; any other URL anchors only the one search candidate whose sources include it.
// With no URL, the name search must return exactly one candidate tied to HackAI (event or graph edge), else the person "needs pick".
// --seed=hackai instead: (a) HackAI hosts/attendees, (b) Jacob's graph, (c) their teammates (cap 1,500), anchored by their source page.
// Run from rooms/: tsx --env-file=.env scripts/prewarm.mts --seed=hackai | <file> [--no-agents] [--fc-cap=15000] [--exa-cap=5]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  agentTotals, corroboratedCandidates, createPrewarmSession, decideAnchor, enqueueCandidateSearch, gpu, gpuStats, normName, openStructuralJobs,
  parseLine, researchedRecently, runBatch, seedA, seedB, seedC, sql, startAnchoredResearch, upsertPerson, type Candidate, type Seed,
} from '../packages/core/src/index';

// ---- zero OpenRouter: every fetch this process makes is counted by host, and the batch stops if one goes to openrouter.ai.
const realFetch = globalThis.fetch;
const calls = { openrouter: 0, firecrawl: 0, exa: 0, telus: 0 };
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = String(input instanceof Request ? input.url : input);
  if (/openrouter\.ai/.test(u)) { calls.openrouter++; throw new Error('OpenRouter is not allowed in the prewarm batch'); }
  if (/firecrawl\.dev/.test(u) && !/credit-usage/.test(u)) calls.firecrawl++;
  if (/api\.exa\.ai/.test(u)) calls.exa++;
  if (process.env.QWEN_BASE_URL && u.startsWith(process.env.QWEN_BASE_URL)) calls.telus++;
  return realFetch(input, init);
}) as typeof fetch;

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const FC_CAP = Number(arg('fc-cap') ?? 15_000), EXA_CAP = Number(arg('exa-cap') ?? 5), EXA_PER_SEARCH = 0.005;
const OPEN_CAP = Number(arg('open-cap') ?? 20); // structural jobs in the queue before the batch waits (leaves the worker's other slots free)
const JACOB_SESSION = '8287b9d6-1696-4562-867c-b666930b5b7e';
const STATE = arg('state') ?? 'prewarm-state.json';
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const db = sql();

async function firecrawlRemaining(): Promise<number | null> {
  try {
    const r = await realFetch('https://api.firecrawl.dev/v2/team/credit-usage', { headers: { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` }, signal: AbortSignal.timeout(15_000) });
    const j = (await r.json()) as { data?: { remainingCredits?: number; remaining_credits?: number } };
    return j.data?.remainingCredits ?? j.data?.remaining_credits ?? null;
  } catch { return null; }
}

// ---- state (resumable): who is done, and the counters.
type State = { done: Record<string, string>; counts: Record<string, number>; fcStart: number | null; searches: number; startedAt: string };
const state: State = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { done: {}, counts: {}, fcStart: null, searches: 0, startedAt: new Date().toISOString() };
const save = () => writeFileSync(STATE, JSON.stringify(state));
const bump = (k: string) => { state.counts[k] = (state.counts[k] ?? 0) + 1; };

state.fcStart ??= await firecrawlRemaining();
const useExa = process.env.USE_EXA === '1' && !!process.env.EXA_API_KEY;
log(`start: Firecrawl remaining ${state.fcStart ?? 'unknown'}, Exa ${useExa ? 'on' : 'off (USE_EXA unset: searches use Firecrawl)'}, caps ${FC_CAP} credits / $${EXA_CAP}`);
let stopReason: string | null = null;
async function budget(): Promise<string | null> {
  const now = await firecrawlRemaining();
  const used = state.fcStart != null && now != null ? state.fcStart - now : 0;
  const exa = useExa ? state.searches * EXA_PER_SEARCH : 0;
  log(`budget: Firecrawl used ${used} of ${FC_CAP} (remaining ${now ?? '?'}; counts every process on the key), Exa $${exa.toFixed(2)} of $${EXA_CAP}, OpenRouter calls ${calls.openrouter}, TELUS calls ${calls.telus}`);
  if (calls.openrouter > 0) return 'an OpenRouter call was attempted';
  if (used >= FC_CAP) return `Firecrawl cap reached (${used})`;
  if (exa >= EXA_CAP) return `Exa cap reached ($${exa.toFixed(2)})`;
  return null;
}

// ---- one person through the same pipeline a signed-up user gets.
async function waitForSearch(sessionId: string, name: string): Promise<Candidate[] | null> {
  for (let i = 0; i < 120; i++) {
    const [j] = await db`select status, result from jobs where dedupe_key = ${'resolve_candidates:' + normName(name)}`;
    if (j?.status === 'done') return (j.result?.data?.candidates as Candidate[]) ?? [];
    if (j?.status === 'dead') return null;
    await sleep(1000);
  }
  return null;
}

async function prewarmPerson(p: { name: string; urls: string[]; seed?: Seed }): Promise<string> {
  while ((await openStructuralJobs()) > OPEN_CAP) await sleep(1500);
  const sessionId = await createPrewarmSession(p.name);
  // Seed people are anchored by the page that put them in the graph: their Devpost/GitHub handle.
  if (p.seed && (p.seed.devpost || p.seed.github)) {
    if (await researchedRecently(p.seed)) return 'fresh';
    await startAnchoredResearch(sessionId, p.seed.id, p.seed);
    return 'anchored';
  }
  // Seeds from (b)/(c) without a profile handle are never widened to a name search.
  if (p.seed && p.seed.set !== 'a') return 'no_profile_anchor';
  // A URL on the line or a corroborated single candidate, else needs pick.
  const out = await enqueueCandidateSearch(sessionId, p.name);
  if (out === 'queued') state.searches++;
  const handlesOnLine = p.urls.some((u) => /devpost\.com\/|github\.com\//i.test(u));
  const cands = handlesOnLine ? [] : await waitForSearch(sessionId, p.name);
  if (cands === null) return 'search_failed';
  const anchor = decideAnchor({ urls: p.urls, candidates: cands, corroborated: await corroboratedCandidates(cands) });
  if (anchor.status === 'needs_pick') { await db`insert into agent_events (session_id, agent, status, message) values (${sessionId}, 'rooms', 'done', ${'Needs pick: ' + anchor.reason})`; return 'needs_pick'; }
  const person = await upsertPerson({ name: p.name, devpost: anchor.devpost, github: anchor.github, confidence: 0.95 }, anchor.devpost ? `https://devpost.com/${anchor.devpost}` : `https://github.com/${anchor.github}`);
  if (await researchedRecently(anchor)) return 'fresh';
  await startAnchoredResearch(sessionId, person.id, anchor);
  return 'anchored';
}

async function runList(label: string, people: { name: string; urls: string[]; seed?: Seed; key: string }[]) {
  log(`${label}: ${people.length} people`);
  let i = 0;
  for (const p of people) {
    if (stopReason) return;
    if (state.done[p.key]) continue;
    let outcome: string;
    try { outcome = await prewarmPerson(p); } catch (e) { outcome = 'error'; log('error', p.name, String(e).slice(0, 160)); }
    state.done[p.key] = outcome; bump(outcome); bump(`${label}:${outcome}`);
    if (++i % 100 === 0) { save(); log(`${label}: ${i} done`, JSON.stringify(state.counts)); stopReason = await budget(); }
  }
  save();
}

// ---- the agent batch on the TELUS GPU: seed people first, then the whole stored corpus. Yields to live runs.
let liveSeen = false;
const liveWatch = setInterval(async () => {
  try {
    const [r] = await db`select count(*)::int n from jobs where kind = 'swarm_run' and status = 'running' and locked_at > now() - interval '5 minutes'`;
    const live = (r.n as number) > 0;
    if (live !== liveSeen) { gpu.live(live ? 1 : -1); liveSeen = live; log(live ? 'live swarm running: batch agents paused' : 'live swarm done: batch agents resume'); }
  } catch { /* keep the last state */ }
}, 1000);

const agentsOff = process.argv.includes('--no-agents');
let batch: Promise<unknown> = Promise.resolve();
const seedOrder: string[] = [];
function startAgents() {
  if (agentsOff) return;
  const runId = randomUUID();
  log(`agents: batch ${runId.slice(0, 8)} on the TELUS GPU, width ${gpu.cap}`);
  batch = runBatch(runId, gpu.cap, seedOrder, async () => !!stopReason, log).then((st) => log('agents finished', JSON.stringify(st)));
}
const agentTicker = setInterval(async () => {
  try { const t = await agentTotals(); log(`agents: ${t.agentRuns} runs, ${t.pagesRead} pages, ${t.tokensOnTelus} tokens on TELUS, ${t.tiesAdded} ties, ${t.rolesAdded} roles, verifier rejected ${t.verifierRejected}/${t.verifierChecked}; this process ${gpuStats.calls} calls, ${gpuStats.busy} busy`); } catch { /* next tick */ }
}, 60_000);
const budgetTicker = setInterval(async () => { const r = await budget(); if (r) stopReason ??= r; }, 60_000);

if (arg('seed') === 'hackai') {
  const a = await seedA();
  const ab = new Set(a.map((s) => s.id));
  const b = await seedB(JACOB_SESSION, ab);
  for (const s of b) ab.add(s.id);
  const cNow = await seedC([...ab], ab);
  log(`sizes before the run: a=${a.length} (with a profile handle ${a.filter((s) => s.devpost || s.github).length}), b=${b.length} (${b.filter((s) => s.devpost || s.github).length}), c=${cNow.length} (cap 1500)`);
  seedOrder.push(...a.map((s) => s.id), ...b.map((s) => s.id), ...cNow.map((s) => s.id));
  startAgents();
  await runList('a', a.map((s) => ({ name: s.name, urls: [], seed: s, key: s.id })));
  await runList('b', b.map((s) => ({ name: s.name, urls: [], seed: s, key: s.id })));
  // (c) is read again after (a) and (b) are researched: their teammates are known now.
  const c = await seedC([...ab], ab);
  log(`c after research: ${c.length}`);
  for (const s of c) if (!seedOrder.includes(s.id)) seedOrder.push(s.id);
  await runList('c', c.map((s) => ({ name: s.name, urls: [], seed: s, key: s.id })));
} else {
  const file = process.argv.slice(2).find((x) => !x.startsWith('--'));
  if (!file) throw new Error('usage: prewarm.mts --seed=hackai | <file>');
  const lines = readFileSync(file, 'utf8').split('\n').map(parseLine).filter((l): l is NonNullable<typeof l> => !!l);
  startAgents();
  await runList('file', lines.map((l) => ({ ...l, key: `line:${normName(l.name)}` })));
}

log('structural prewarm finished', JSON.stringify(state.counts));
const anchored = Object.values(state.done).filter((v) => v === 'anchored' || v === 'fresh').length;
const needsPick = Object.values(state.done).filter((v) => v === 'needs_pick').length;
log(`anchored ${anchored} (of which already fresh ${state.counts.fresh ?? 0}), needs pick ${needsPick}, no profile anchor ${state.counts.no_profile_anchor ?? 0}`);
await batch;
clearInterval(agentTicker); clearInterval(budgetTicker); clearInterval(liveWatch);
stopReason ??= await budget();
const t = await agentTotals();
log('agents total', JSON.stringify(t));
log(`OpenRouter calls from this batch: ${calls.openrouter} (must be 0)`);
log(`done${stopReason ? ` (stopped: ${stopReason})` : ''}`);
save();
await db.end();
process.exit(calls.openrouter === 0 ? 0 : 1);
