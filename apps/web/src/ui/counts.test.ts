import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownPages, readSites, runCounts, siteCount, countsLine } from './swarm/counts';
import { pageWords, rowTitle, stepWords } from './swarm/words';
import type { Swarm, SwarmAgent } from './swarm/data';
import type { Profile } from './profiles';

const page = (id: string, url: string, status: SwarmAgent['status'] = 'done', over: Partial<SwarmAgent> = {}): SwarmAgent =>
  ({ id, kind: 'web page', label: `Reading ${url}`, source: /devpost/.test(url) ? 'Devpost' : /github/.test(url) ? 'GitHub' : new URL(url).hostname, status, ms: 10, found: null, url, host: new URL(url).hostname.replace(/^www\./, ''), ...over });
const own = (site: Profile['site'], state: Profile['state']): Profile => ({ site, host: `${site.toLowerCase()}.com`, state, url: null });

test('counts: a page two agents read counts once, and event-ring pages are not yours', () => {
  const rows = [page('a', 'https://devpost.com/ada'), page('b', 'https://www.devpost.com/ada/', 'running'), page('c', 'https://github.com/ada', 'done', { ring: 'event' })];
  const pages = ownPages(rows);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].status, 'done');
});

test('counts: a site chip shows what was read there, and a site with nothing read is left out', () => {
  const rows = [page('a', 'https://devpost.com/ada'), page('b', 'https://devpost.com/software/x'), page('c', 'https://github.com/ada', 'failed')];
  const sites = readSites(rows, [own('LinkedIn', 'read'), own('TikTok', 'notlinked'), own('Devpost', 'read'), own('GitHub', 'read')], true, { linkedin: 112, instagram: 38, tiktok: 0 });
  assert.deepEqual(sites.map((s) => [s.site, siteCount(s)]), [['LinkedIn', '112 profiles'], ['Devpost', '2 pages'], ['Instagram', '38 profiles']]);
});

test('counts: one set of numbers, with agents as the run width', () => {
  const rows = [page('a', 'https://devpost.com/ada'), page('b', 'https://github.com/ada')];
  const sites = readSites(rows, [], false);
  const swarm = { agents: rows, totals: { agents: 595, running: 3, done: 2, failed: 0, people: 258, events: 4, sources: 60 }, settled: false,
    run: { width: 128, inUse: 48, peak: 96, modelCalls: 195 } } as unknown as Swarm;
  const c = runCounts({ swarm, sites, lanes: { width: 128, active: 40 }, graph: { people: 10, events: 1 } });
  assert.deepEqual(c, { agents: 128, working: 48, pages: 2, sites: 2, people: 258, events: 4, calls: 195 });
  assert.equal(countsLine(c), '128 agents · 2 pages on 2 sites · 258 people');
  // a run that reports no lanes has no agent count, rather than a made-up one
  assert.equal(runCounts({ swarm: { ...swarm, run: null } as Swarm, sites }).agents, null);
});

test('counts: never fewer people or pages than the server reported', () => {
  const rows = [page('a', 'https://devpost.com/ada')];
  const sites = readSites(rows, [], false);
  const swarm = { agents: rows, totals: { agents: 10, running: 3, done: 1, failed: 0, people: 81, events: 2, sources: 4, pages: 40 }, settled: false, run: null } as unknown as Swarm;
  const c = runCounts({ swarm, sites, graph: { people: 0, events: 0 }, server: { pagesRead: 52, peopleFound: 256, eventsFound: 5 } });
  assert.equal(c.pages, 52);
  assert.equal(c.people, 256);
  assert.equal(c.events, 5);
  // before the graph or the stream arrives, the swarm's own totals stand
  assert.equal(runCounts({ swarm, sites }).people, 81);
});

test('words: a page and a tool call read as plain words, never a raw lane line or url', () => {
  assert.equal(pageWords('https://devpost.com/kaitlyn-chit'), "Kaitlyn Chit's Devpost");
  assert.equal(pageWords('https://x.com/lucashjin'), 'lucashjin on X');
  assert.equal(pageWords('https://devpost.com/software/gg-6zqrfd'), 'a project on Devpost');
  assert.equal(pageWords('https://devpost.com/caleb-chin04'), 'a profile on Devpost');
  assert.equal(pageWords('https://stephenni.ca/about'), 'a page on stephenni.ca');
  assert.equal(rowTitle({ label: 'Lane 43: fetch_page https://devpost.com/kaitlyn-chit' }), "Kaitlyn Chit's Devpost");
  assert.equal(rowTitle({ title: 'Ada Lovelace', url: 'https://devpost.com/ada' }), 'Ada Lovelace');
  assert.equal(rowTitle({ title: 'LarpHacks: The Larp Never Stops. Register here: https://lum…' }), 'LarpHacks: The Larp Never Stops');
  assert.equal(pageWords('https://hackai-summer.devpost.com/'), 'Hackai Summer on Devpost');
  assert.equal(stepWords({ tool: 'fetch', url: 'https://devpost.com/kaitlyn-chit', status: 'running' }), "Reading Kaitlyn Chit's Devpost");
  assert.equal(stepWords({ tool: 'read', toolName: 'read_stored', url: 'https://x.com/lucashjin', status: 'ok' }), 'Fetched lucashjin on X');
  assert.equal(stepWords({ tool: 'search', query: 'Ada Lovelace Toronto', status: 'ok' }), 'Searched for “Ada Lovelace Toronto”');
});
