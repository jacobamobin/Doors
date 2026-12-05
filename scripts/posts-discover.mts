// Usage: tsx --env-file=.env scripts/posts-discover.mts [--series=6] [--minutes=8] [--only=hackthevalley] [--region=toronto|ontario|all] [--kind=hackathon|tech] [--years=2023] [--live]
// Finds public posts about hackathons (and later other tech events) through web search only, in priority order: the three Stan events,
// Jacob's hackathons, then the largest Toronto-area hackathons from 2024-2026. Per event series it:
//  1. records the official Instagram / X / TikTok / LinkedIn / YouTube accounts linked from the event's own pages, its Luma hosts and
//     search results for its profile (event_accounts);
//  2. runs cached Firecrawl searches (site:instagram.com, tiktok.com, x.com, linkedin.com/posts, youtube.com) for its name, hashtag and handle;
//  3. stores each new post once (by post key) hidden, asks Qwen which edition it is about, and shows the ones that are;
//  4. links handles in the posts to people by evidence and adds presence edges.
// Idempotent and resumable: searches are cached, a series is marked done in .cache/social/state.json, unjudged posts are judged next run.
import {
  accountsFromPages, BudgetSpent, creditsUsed, db, isPlatformAccount, judgeEditions, linkMentions, log, profileUrl, search, seriesKey, seriesName,
  snippetMentions, state, saveState, syncPresence, type Edition, type Hit,
} from './posts-lib.mts';
import { handleFromHit, normalizePostUrl, normHandle, postKey, postTime, stripChrome, type SocialPlatform } from '../packages/core/src/index';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const maxSeries = Number(arg('series', '6')), minutes = Number(arg('minutes', '8')), only = arg('only', ''), region = arg('region', 'toronto'), kind = arg('kind', 'hackathon');
const deadline = Date.now() + minutes * 60_000;
// --live: only the Stan series, searched again for posts from the last 48 hours (cached per 30-minute bucket), never marked done.
const live = process.argv.includes('--live');
// --years=2023 runs the earlier year once 2024-2026 is done (default 2024-2026).
const [y0, y1] = arg('years', '2024-2026').split('-').map(Number), from = `${y0}-01-01`, to = `${(y1 || y0) + 1}-01-01`;
const STAN_URLS = ['https://luma.com/hackaistan', 'https://soon-hackathon.devpost.com', 'https://soon-hackathon-f26.devpost.com', 'https://hackai-to.devpost.com', 'https://hackai-toronto.devpost.com'];
// The organiser and sponsor accounts of the Stan events, from their own pages and bios (Stan, the HackAI brand, the hosts, SOON).
const STAN_SEED: { platform: SocialPlatform; handle: string }[] = [
  { platform: 'instagram', handle: 'stanforcreators' }, { platform: 'instagram', handle: 'stanleybystan' }, { platform: 'instagram', handle: 'hackaitoronto' },
  { platform: 'instagram', handle: 'jaychopra_' }, { platform: 'x', handle: 'jaychopra_' }, { platform: 'x', handle: 'stanleybystan' },
  { platform: 'linkedin', handle: 'stanwithme' }, { platform: 'tiktok', handle: 'stanforcreators' },
];
const SOON_SEED: { platform: SocialPlatform; handle: string }[] = [{ platform: 'instagram', handle: 'soon.hackathon' }, { platform: 'linkedin', handle: 'uoft-soon' }];

type Ev = { id: string; name: string; url: string; starts_at: Date | null; attendee_count: number | null; city: boolean; hosts: { name: string }[]; jacob: boolean; stan: boolean };
const box = region === 'toronto' ? [43.3, 44.2, -80.1, -78.7] : region === 'ontario' ? [42.0, 46.5, -83.5, -74.3] : [-90, 90, -180, 180];
const rows = await db<Ev[]>`
  select e.id, e.name, e.url, e.starts_at, e.attendee_count, e.city, e.hosts,
    e.id in (select ed.dst_id from edges ed join people pe on pe.id = ed.src_id where lower(pe.devpost) = 'jacobamobin' and ed.kind = 'attended') as jacob,
    rtrim(e.url, '/') = any(${STAN_URLS}) as stan
  from events e where e.merged_into is null and e.starts_at >= ${from} and e.starts_at < ${to}
    and (${kind} = 'tech' and e.kind <> 'hackathon' and e.city or ${kind} = 'hackathon' and e.kind = 'hackathon')
    and (e.lat between ${box[0]} and ${box[1]} and e.lng between ${box[2]} and ${box[3]}
      or rtrim(e.url, '/') = any(${STAN_URLS}))`;

// The same listing stored twice (with and without a trailing slash): keep the city row, the one the app lists.
const byUrl = new Map<string, Ev>();
for (const r of rows) {
  const k = r.url.replace(/\/$/, '').toLowerCase(), prev = byUrl.get(k);
  if (!prev || (r.city && !prev.city) || (r.city === prev.city && (r.jacob || r.stan) && !(prev.jacob || prev.stan))) byUrl.set(k, prev && (prev.jacob || prev.stan) ? { ...r, jacob: true, stan: r.stan || prev.stan } : r);
}
// Editions of one series share a key; a key that starts another (hackaitoronto / hackaitorontostanhq) is the same series.
const series = new Map<string, Ev[]>();
const keys = [...byUrl.values()].map((e) => ({ e, k: seriesKey(e.name) })).filter((x) => x.k.length >= 4).sort((a, b) => a.k.length - b.k.length);
for (const { e, k } of keys) {
  const root = [...series.keys()].find((s) => s.length >= 6 && k.startsWith(s)) ?? k;
  series.set(root, [...(series.get(root) ?? []), e]);
}
const rank = (es: Ev[]) => (es.some((e) => e.stan) ? 0 : es.some((e) => e.jacob) ? 1 : 2);
const order = [...series.entries()].sort((a, b) => rank(a[1]) - rank(b[1]) || Math.max(...b[1].map((e) => e.attendee_count ?? 0)) - Math.max(...a[1].map((e) => e.attendee_count ?? 0)));
const st = state() as ReturnType<typeof state> & { discoverDone?: Record<string, string> };
st.discoverDone ??= {};
const todo = order.filter(([k, es]) => (live ? es.some((e) => e.stan) && (!only || k.includes(only)) : only ? k.includes(only) : !st.discoverDone![`${kind}:${k}`])).slice(0, maxSeries);
log(`${order.length} series, ${order.filter(([k]) => st.discoverDone![`${kind}:${k}`]).length} done; this batch: ${todo.map(([k]) => k).join(', ')}; credits used ${await creditsUsed()}`);

const like = (h: string, key: string) => {
  const a = h.replace(/[^a-z0-9]/g, ''), b = key.replace(/hackathon$/, 'hack');
  return a.length >= 4 && (a.includes(b.slice(0, Math.min(8, b.length))) || b.includes(a.replace(/(official|hq|team|club)$/, '')) || a.includes(key.slice(0, 6)));
};
const PLAT: Record<string, SocialPlatform> = { instagram: 'instagram', x: 'x', tiktok: 'tiktok', linkedin: 'linkedin', youtube: 'youtube' };

let stopped = false;
for (const [key, eds] of todo) {
  if (Date.now() > deadline || stopped) break;
  eds.sort((a, b) => +(a.starts_at ?? 0) - +(b.starts_at ?? 0));
  const latest = eds[eds.length - 1];
  const names = [...new Set(eds.map((e) => seriesName(e.name)).filter((n) => n.length >= 4))];
  const base = names.sort((a, b) => a.length - b.length)[0] ?? seriesName(latest.name);
  log(`== ${base} (${eds.length} edition${eds.length === 1 ? '' : 's'}: ${eds.map((e) => `${e.name} ${e.starts_at?.toISOString().slice(0, 10)}`).join('; ')})`);

  // 1. Official accounts from the event's own pages and its Luma hosts.
  const accounts = new Map<string, { platform: SocialPlatform; handle: string; url: string; source: string }>();
  const addAcc = (a: { platform: SocialPlatform; handle: string; url: string; source: string }) => { if (!isPlatformAccount(a.handle) && !accounts.has(`${a.platform}:${a.handle}`)) accounts.set(`${a.platform}:${a.handle}`, a); };
  for (const e of eds) for (const a of await accountsFromPages(e.url)) addAcc(a);
  const hosts = await db<{ instagram: string | null; x: string | null }[]>`select p.instagram, p.x from edges ed join people p on p.id = ed.src_id
    where ed.kind = 'hosted' and not ed.hidden and not p.hidden and ed.dst_id = any(${eds.map((e) => e.id)}::uuid[])`;
  for (const h of hosts) {
    const ig = normHandle(h.instagram), x = normHandle(h.x);
    if (ig) addAcc({ platform: 'instagram', handle: ig, url: profileUrl('instagram', ig), source: 'luma host' });
    if (x) addAcc({ platform: 'x', handle: x, url: profileUrl('x', x), source: 'luma host' });
  }
  if (eds.some((e) => e.stan)) for (const a of key.startsWith('soon') ? SOON_SEED : STAN_SEED) addAcc({ ...a, url: profileUrl(a.platform, a.handle), source: 'organiser' });

  // 2. Searches (cached; a repeated query costs nothing).
  const years = [...new Set(eds.map((e) => e.starts_at?.getUTCFullYear()).filter(Boolean))].slice(-2);
  const tag = key.replace(/[^a-z0-9]/g, '');
  const igHandle = [...accounts.values()].find((a) => a.platform === 'instagram' && like(a.handle, key))?.handle;
  const queries = [
    `site:instagram.com "${base}"`,
    ...years.map((y) => `site:instagram.com "${base}" ${y}`),
    `site:instagram.com "#${tag}"`,
    ...(igHandle ? [`site:instagram.com "@${igHandle}"`] : []),
    ...(eds.some((e) => e.stan) ? ['site:instagram.com "HackAI" Stan Toronto', 'site:instagram.com "SOON Hackathon"', 'site:instagram.com stanforcreators hackathon'] : []),
    `site:tiktok.com "${base}"`, `site:x.com "${base}"`, `site:linkedin.com/posts "${base}"`, `site:youtube.com "${base}"`,
  ];
  // Live: the event is on now, so ask for the last 48 hours only (one cache entry per 30 minutes).
  const now = eds.some((e) => e.starts_at && Math.abs(+e.starts_at - Date.now()) < 7 * 86_400_000);
  const opts = live && now ? { tbs: 'qdr:h48', bucket: new Date(Math.floor(Date.now() / 1_800_000) * 1_800_000).toISOString() } : {};
  if (live) {
    queries.length = 0;
    const terms = key.startsWith('soon') ? '("SOON Hackathon" OR "#soonhackathon" OR "soon.hackathon")' : '("HackAI" OR "Hack AI" OR stanhq OR "#hackai")';
    const at = [...accounts.values()].filter((a) => a.source === 'organiser' || a.source === 'luma host').map((a) => `"@${a.handle}"`);
    for (const site of ['instagram.com', 'x.com', 'linkedin.com/posts', 'tiktok.com']) {
      queries.push(`site:${site} ${terms}`);
      if (!key.startsWith('soon')) queries.push(`site:${site} "build in public" Stan`);
      if (at.length) queries.push(`site:${site} (${[...new Set(at)].join(' OR ')})`);
    }
  }
  const hits: { q: string; h: Hit }[] = [];
  let paid = 0;
  try {
    for (const q of [...new Set(queries)]) {
      const r = await search(q, 10, opts);
      if (!r.cached) paid++;
      for (const h of r.hits) hits.push({ q, h });
    }
  } catch (e) {
    if (e instanceof BudgetSpent) { log(String(e.message)); stopped = true; } else log('search error', String(e).slice(0, 200));
    if (!hits.length) break;
  }

  // Profile pages in the results are candidate official accounts when their name matches the series.
  for (const { h } of hits) {
    const m = /^https?:\/\/(?:www\.)?(instagram|tiktok|x|twitter)\.com\/@?([A-Za-z0-9._]{2,30})\/?$/.exec(h.url);
    if (!m) continue;
    const platform = PLAT[m[1] === 'twitter' ? 'x' : m[1]], handle = normHandle(m[2]);
    const title = h.title.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (handle && platform && (like(handle, key) || title.includes(key.slice(0, 8)))) addAcc({ platform, handle, url: profileUrl(platform, handle), source: 'search: profile page' });
  }
  for (const e of eds) for (const a of accounts.values())
    await db`insert into event_accounts (event_id, platform, handle, url, source) values (${e.id}, ${a.platform}, ${a.handle}, ${a.url}, ${a.source}) on conflict do nothing`;

  // 3. New posts, stored once each, hidden until judged.
  const seen = new Set<string>();
  let added = 0;
  for (const { q, h } of hits) {
    const p = normalizePostUrl(h.url);
    if (!p) continue;
    const k = postKey(p.url);
    if (seen.has(k)) continue;
    seen.add(k);
    const [dup] = await db`select 1 from event_posts where post_key = ${k} or url = ${p.url} limit 1`;
    if (dup) continue;
    const at = postTime(p.platform, p.url);
    // The edition nearest the post's time (judging may move it).
    const near = at ? [...eds].sort((a, b) => Math.abs(+(a.starts_at ?? 0) - Date.parse(at)) - Math.abs(+(b.starts_at ?? 0) - Date.parse(at)))[0] : latest;
    const caption = stripChrome([h.title, h.snippet].filter(Boolean).join(' — ')).slice(0, 600);
    await db`insert into event_posts (event_id, platform, url, author_handle, caption, posted_at, kind, hidden, source, post_key)
      values (${near.id}, ${p.platform}, ${p.url}, ${handleFromHit(p, h.title, h.snippet)}, ${caption || null}, ${at}, ${p.kind}, true, ${'discover: ' + q}, ${k}) on conflict (url) do nothing`;
    added++;
  }

  // 4. Judge every unjudged post of this series (including ones left over from an interrupted run).
  const pending = await db<{ id: string; platform: string; url: string; caption: string | null; caption_full: string | null; posted_at: Date | null; author_handle: string | null; author_name: string | null; enrich_attempts: number }[]>`
    select id, platform, url, caption, caption_full, posted_at, author_handle, author_name, enrich_attempts from event_posts
    where verdict is null and source like 'discover:%' and event_id = any(${eds.map((e) => e.id)}::uuid[])`;
  const editions: Edition[] = eds.map((e) => ({ id: e.id, name: e.name, startsAt: e.starts_at?.toISOString() ?? null, hosts: (e.hosts ?? []).map((x) => x.name) }));
  const handles = [...accounts.values()].map((a) => `@${a.handle}`);
  const tally = { keep: 0, earlier: 0, drop: 0 };
  const batches: (typeof pending)[] = [];
  for (let i = 0; i < pending.length; i += 8) batches.push(pending.slice(i, i + 8));
  await Promise.all(batches.map(async (b) => {
    const input = b.map((p, i) => ({ i, platform: p.platform, url: p.url, postedAt: p.posted_at?.toISOString() ?? null, text: `${p.author_handle ? '@' + p.author_handle + ': ' : ''}${p.caption_full ?? p.caption ?? ''}` }));
    const v = await judgeEditions(base, editions, input, handles).catch((e) => { log('judge error', String(e).slice(0, 120)); return null; });
    if (!v) return;
    for (const [i, p] of b.entries()) {
      const r = v[i];
      tally[r.verdict]++;
      const ev = r.verdict === 'keep' ? editions[r.edition].id : null;
      await db`update event_posts set verdict = ${r.verdict}, hidden = ${r.verdict !== 'keep'}, event_id = coalesce(${ev}::uuid, event_id) where id = ${p.id}`;
    }
  }));

  // 5. Who is in the new posts (from the snippet until the post is enriched), links, presence.
  for (const p of pending) {
    const ms = snippetMentions(p as never);
    if (ms.length) await db`insert into post_mentions ${db(ms.map((m) => ({ post_id: p.id, handle: m.handle, platform: p.platform, kind: m.kind })))} on conflict do nothing`;
  }
  const ids = pending.map((p) => p.id);
  const l = await linkMentions(ids);
  const edges = await syncPresence(ids);
  await db`update events e set post_count = (select count(*) from event_posts p where (p.event_id = e.id or p.event_id in (select id from events m where m.merged_into = e.id)) and not p.hidden)
    where e.id = any(${eds.map((e) => e.id)}::uuid[])`;
  log(`   accounts ${accounts.size} (${[...accounts.values()].map((a) => `${a.platform}:@${a.handle}`).slice(0, 6).join(' ')}), searches ${queries.length} (${paid} paid), hits ${hits.length}, new posts ${added}, judged ${JSON.stringify(tally)}, linked ${l.linked}, presence +${edges}`);
  if (!stopped && !live) { st.discoverDone![`${kind}:${key}`] = new Date().toISOString(); const cur = state(); saveState({ ...cur, discoverDone: st.discoverDone } as never); }
}
const [t] = await db`select count(*) filter (where not hidden)::int as visible, count(*)::int as total, (select count(distinct event_id)::int from event_posts where not hidden) as events from event_posts`;
log(`totals ${JSON.stringify(t)}; credits used ${await creditsUsed()}`);
await db.end();
