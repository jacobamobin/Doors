/**
 * Dev fixture: a hand-written downtown-Toronto graph (invented people, real venues) and a scripted
 * stream of agent events, served through the same `RoomsApi` interface as the real backend.
 * Everything is scheduled on the shared clock so `__rooms.tick()` can replay it deterministically.
 */
import type { AgentEvent, Edge, Event, Graph, Person, Place } from '@rooms/core';
import type { Candidate, ItemMsg, RoomsApi, StreamHandlers } from '@/state/api';
import { clock } from '@/state/clock';

function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = prng(20261205);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const PLACES: Place[] = [
  { id: 'pl-stan', name: 'Stan HQ', kind: 'company', address: '100 Queens Quay E, Toronto', lat: 43.6435, lng: -79.369, photoUrl: null, externalId: 'osm:way/1001' },
  { id: 'pl-gbc', name: 'George Brown Waterfront', kind: 'campus', address: '51 Dockside Dr, Toronto', lat: 43.6441, lng: -79.3652, photoUrl: null, externalId: 'osm:way/1002' },
  { id: 'pl-market', name: 'St. Lawrence Market', kind: 'venue', address: '93 Front St E, Toronto', lat: 43.6487, lng: -79.3715, photoUrl: null, externalId: 'osm:way/1003' },
  { id: 'pl-union', name: 'Union Station', kind: 'venue', address: '65 Front St W, Toronto', lat: 43.6453, lng: -79.3806, photoUrl: null, externalId: 'osm:way/1004' },
  { id: 'pl-harbour', name: 'Harbourfront Centre', kind: 'venue', address: '235 Queens Quay W, Toronto', lat: 43.6389, lng: -79.382, photoUrl: null, externalId: 'osm:way/1005' },
  { id: 'pl-distillery', name: 'Distillery District', kind: 'venue', address: '55 Mill St, Toronto', lat: 43.6503, lng: -79.3596, photoUrl: null, externalId: 'osm:way/1006' },
  { id: 'pl-mtcc', name: 'Metro Toronto Convention Centre', kind: 'venue', address: '255 Front St W, Toronto', lat: 43.6434, lng: -79.3866, photoUrl: null, externalId: 'osm:way/1007' },
  { id: 'pl-loft', name: 'Northwind Labs', kind: 'company', address: '25 The Esplanade, Toronto', lat: 43.6468, lng: -79.3747, photoUrl: null, externalId: 'osm:way/1008' },
];
const P = Object.fromEntries(PLACES.map((p) => [p.id, p]));

const ev = (id: string, name: string, kind: Event['kind'], url: string, startsAt: string, hours: number | null, place: string | null, lat?: number, lng?: number): Event => {
  const pl = place ? P[place] : null;
  return {
    id, name, kind, url, startsAt,
    endsAt: hours == null ? null : new Date(Date.parse(startsAt) + hours * 3600e3).toISOString(),
    lat: lat ?? pl?.lat ?? null, lng: lng ?? pl?.lng ?? null, placeId: place,
  };
};
const EVENTS: Event[] = [
  ev('ev-hackai26', 'HackAI Toronto', 'hackathon', 'https://luma.com/hackaistan', '2026-12-04T22:00:00Z', 44, 'pl-stan'),
  ev('ev-hackai25', 'HackAI Summer', 'hackathon', 'https://hackai-summer.devpost.com/', '2025-06-13T22:00:00Z', 40, 'pl-stan'),
  ev('ev-buildnight', 'Waterfront Build Night', 'meetup', 'https://lu.ma/waterfront-build', '2026-03-19T22:30:00Z', 3, 'pl-gbc'),
  ev('ev-demoday', 'Toronto Tech Week Demo Day', 'meetup', 'https://lu.ma/tt-demo-day', '2026-06-24T17:00:00Z', 6, 'pl-mtcc'),
  ev('ev-markethack', 'Market Hack', 'hackathon', 'https://market-hack.devpost.com/', '2025-09-26T22:00:00Z', 36, 'pl-market'),
  ev('ev-htn', 'Hack the North 2025', 'hackathon', 'https://hackthenorth2025.devpost.com/', '2025-09-12T22:00:00Z', 36, null, 43.4723, -80.5449),
  ev('ev-breakfast', 'Founders Breakfast', 'meetup', 'https://lu.ma/founders-breakfast-union', '2026-02-11T13:00:00Z', 2, 'pl-union'),
  ev('ev-ainight', 'Distillery AI Night', 'meetup', 'https://lu.ma/distillery-ai', '2026-10-08T22:00:00Z', 4, 'pl-distillery'),
  ev('ev-opendata', 'Open Data Weekend', 'hackathon', 'https://open-data-weekend.devpost.com/', '2025-04-11T22:00:00Z', 40, 'pl-harbour'),
  ev('ev-agents', 'Agents in Prod Meetup', 'meetup', 'https://lu.ma/agents-in-prod', '2026-08-13T22:00:00Z', 3, 'pl-loft'),
  ev('ev-treehacks', 'TreeHacks 2026', 'hackathon', 'https://treehacks-2026.devpost.com/', '2026-02-13T23:00:00Z', 36, null, 37.4275, -122.1697),
  ev('ev-winter', 'Winter Build Night', 'meetup', 'https://lu.ma/winter-build-night', '2027-01-14T23:00:00Z', 3, 'pl-distillery'),
];

const FIRST = ['Maya', 'Priya', 'Noor', 'Dana', 'Theo', 'Amara', 'Ravi', 'Lena', 'Kofi', 'Sana', 'Jonah', 'Mei', 'Ezra', 'Isla', 'Omar', 'Hana', 'Felix', 'Zara', 'Mateo', 'Ines', 'Kai', 'Yara', 'Arjun', 'Chloe', 'Tariq', 'Nadia', 'Luca', 'Aiko', 'Malik', 'Freya', 'Diego', 'Leila', 'Owen', 'Sofia', 'Idris', 'Rhea', 'Caleb', 'Anya', 'Samir', 'June', 'Bram', 'Tessa', 'Wen', 'Aria', 'Nico', 'Elif', 'Rohan', 'Clara', 'Jalen', 'Mira', 'Hugo', 'Esme', 'Darius', 'Lucia', 'Ade', 'Vera', 'Reza', 'Ivy', 'Tomas', 'Nia'];
const LAST = ['Okafor', 'Raman', 'Haddad', 'Kowalski', 'Lindqvist', 'Mensah', 'Iyer', 'Duarte', 'Asante', 'Qureshi', 'Brandt', 'Zhou', 'Feld', 'MacLeod', 'Farouk', 'Sato', 'Novak', 'Rahimi', 'Castillo', 'Moreau', 'Tanaka', 'Haidari', 'Mehta', 'Bouchard', 'Nasser', 'Petrova', 'Romano', 'Kimura', 'Ellison', 'Strand', 'Navarro', 'Karimi', 'Doyle', 'Lindgren', 'Bello', 'Kapoor', 'Whitfield', 'Volkova', 'Chaudhry', 'Park', 'De Vries', 'Holm', 'Liang', 'Abadi', 'Ferreira', 'Yilmaz', 'Bose', 'Lambert', 'Brooks', 'Desai', 'Laurent', 'Hart', 'Soltani', 'Ortega', 'Adeyemi', 'Sorensen', 'Tehrani', 'Quinn', 'Silva', 'Achebe'];
const ROLES = ['ML engineer', 'Founder', 'Product designer', 'Full-stack developer', 'CS student, UofT', 'Data scientist', 'iOS developer', 'Infra engineer', 'Software engineer, Waterloo', 'Design engineer', 'Researcher', 'Backend developer'];
const ORGS = ['Northwind Labs', 'Cohere', 'Shopify', 'Wealthsimple', 'Stan', 'UofT', 'Waterloo', 'Faire', 'Ada', 'Clearco'];
const WOMEN = new Set(['Maya', 'Priya', 'Noor', 'Dana', 'Amara', 'Lena', 'Sana', 'Mei', 'Isla', 'Hana', 'Zara', 'Ines', 'Yara', 'Chloe', 'Nadia', 'Aiko', 'Freya', 'Leila', 'Sofia', 'Rhea', 'Anya', 'June', 'Tessa', 'Wen', 'Aria', 'Elif', 'Clara', 'Mira', 'Esme', 'Lucia', 'Vera', 'Ivy', 'Nia']);

const ME_ID = 'me';
function person(id: string, name: string, i: number, photo: boolean): Person {
  const first = name.split(' ')[0];
  const user = slug(name).replace(/-/g, '') + (i % 7 === 0 ? i : '');
  return {
    id, name,
    photoUrl: photo ? `https://randomuser.me/api/portraits/${WOMEN.has(first) ? 'women' : 'men'}/${(i * 37) % 97}.jpg` : null,
    headline: `${pick(ROLES)} · ${pick(ORGS)}`,
    devpost: user, github: rnd() < 0.7 ? user : null, lumaId: rnd() < 0.5 ? 'usr-' + user : null,
    x: rnd() < 0.4 ? user : null, instagram: rnd() < 0.3 ? user : null, email: null, site: null,
    publicRole: null, confidence: 0.9, hidden: false,
  };
}

const PROJECTS = ['Sourced', 'Tidepool', 'Ferry Times', 'Quayside', 'Lantern', 'Foghorn', 'Streetcar ETA', 'Paper Trail', 'Kiln', 'Driftwood', 'Harbour Pilot', 'Marquee', 'Signal Fire', 'Waypoint', 'Sous', 'Cartographer', 'Pocket Clerk', 'Brightline', 'Loom', 'Undertow'];

function build(meName: string): Graph {
  const people: Record<string, Person> = {};
  const me = person(ME_ID, meName, 0, false);
  me.headline = 'Builder · Toronto';
  people[ME_ID] = me;
  for (let i = 0; i < 60; i++) {
    const id = 'p' + i;
    people[id] = person(id, `${FIRST[i]} ${LAST[(i * 7) % LAST.length]}`, i + 1, i % 9 !== 4);
  }
  const ids = Object.keys(people).filter((k) => k !== ME_ID);
  const edges: Edge[] = [];
  let eid = 0;
  const edge = (src: string, dst: string, dk: 'person' | 'event' | 'place', kind: Edge['kind'], evidence: string, sourceUrl: string) =>
    edges.push({ id: 'e' + eid++, src: { kind: 'person', id: src }, dst: { kind: dk, id: dst }, kind, evidence, sourceUrl, confidence: 0.9, confirmed: rnd() < 0.15 });

  const meAt = ['ev-hackai26', 'ev-hackai25', 'ev-buildnight', 'ev-markethack', 'ev-htn', 'ev-ainight', 'ev-opendata', 'ev-agents', 'ev-demoday'];
  let proj = 0;
  for (const e of EVENTS) {
    const n = e.kind === 'hackathon' ? 10 + Math.floor(rnd() * 9) : 6 + Math.floor(rnd() * 7);
    const pool = [...ids].sort(() => rnd() - 0.5).slice(0, n);
    const att = meAt.includes(e.id) ? [ME_ID, ...pool] : pool;
    for (const p of att) edge(p, e.id, 'event', 'attended', `${e.kind === 'hackathon' ? 'Submitted a project at' : 'Registered for'} ${e.name}`, e.url);
    if (e.kind === 'hackathon') {
      for (let k = 0; k + 2 < att.length; k += 3 + (k % 2)) {
        const team = att.slice(k, k + 3 + (k % 2));
        const title = PROJECTS[proj++ % PROJECTS.length];
        const url = `https://devpost.com/software/${slug(title)}`;
        for (let a = 0; a < team.length; a++)
          for (let b = a + 1; b < team.length; b++) edge(team[a], team[b], 'person', 'teammate', `Built "${title}" together at ${e.name}`, url);
      }
    }
  }
  // works_at and public roles
  ids.slice(0, 14).forEach((id, i) => {
    const pl = PLACES[i % PLACES.length];
    if (pl.kind !== 'company' && pl.kind !== 'campus') return;
    edge(id, pl.id, 'place', 'works_at', `Lists ${pl.name} on their profile`, `https://github.com/${people[id].github ?? people[id].devpost}`);
  });
  const roles: [string, string, string][] = [['p12', 'pl-stan', 'Head of Community'], ['p31', 'pl-stan', 'Events lead'], ['p44', 'pl-distillery', 'Venue manager'], ['p7', 'pl-loft', 'CTO'], ['p20', 'pl-gbc', 'Program director']];
  for (const [id, pl, role] of roles) {
    people[id].publicRole = role;
    edge(id, pl, 'place', 'role_at', `${role} at ${P[pl].name}, per the team page`, `https://${slug(P[pl].name)}.example.com/team`);
  }
  return {
    meId: ME_ID,
    people,
    events: Object.fromEntries(EVENTS.map((e) => [e.id, e])),
    places: Object.fromEntries(PLACES.map((p) => [p.id, p])),
    edges,
  };
}

/* ---------------- the scripted session ---------------- */

interface Script {
  full: Graph;
  reveal: Map<string, number>; // node id → seconds after pick
  agents: { t: number; agent: string; status: AgentEvent['status']; message: string; url: string | null }[];
}

function script(full: Graph): Script {
  const reveal = new Map<string, number>([[full.meId, 0]]);
  const evs = Object.values(full.events).sort((a, b) => Date.parse(b.startsAt ?? '') - Date.parse(a.startsAt ?? ''));
  evs.forEach((e, i) => {
    reveal.set(e.id, 4 + i * 1.6);
    if (e.placeId && !reveal.has(e.placeId)) reveal.set(e.placeId, 4.4 + i * 1.6);
  });
  for (const p of Object.values(full.places)) if (!reveal.has(p.id)) reveal.set(p.id, 24);
  const firstEvent = new Map<string, number>();
  for (const e of full.edges)
    if (e.kind === 'attended') {
      const t = reveal.get(e.dst.id) ?? 30;
      firstEvent.set(e.src.id, Math.min(firstEvent.get(e.src.id) ?? 99, t));
    }
  let k = 0;
  for (const id of Object.keys(full.people))
    if (!reveal.has(id)) reveal.set(id, Math.min(38, (firstEvent.get(id) ?? 30) + 3 + (k++ % 9) * 0.45));

  const agents: Script['agents'] = [];
  const me = full.people[full.meId];
  const push = (t: number, agent: string, message: string, url: string | null, status: AgentEvent['status'] = 'done') =>
    agents.push({ t, agent, status, message, url });
  push(0.3, 'Devpost profile', `Reading devpost.com/${me.devpost}`, `https://devpost.com/${me.devpost}`, 'running');
  push(1.6, 'Devpost profile', `Found ${evs.length} hackathons and ${12} projects`, `https://devpost.com/${me.devpost}`);
  push(2.0, 'GitHub', `Reading github.com/${me.github ?? me.devpost}`, `https://github.com/${me.github ?? me.devpost}`, 'running');
  let t = 2.6;
  const projects = [...new Set(full.edges.filter((e) => e.kind === 'teammate').map((e) => e.sourceUrl))];
  projects.slice(0, 14).forEach((u, i) => {
    push(t, 'Devpost projects', `Read project ${u.split('/').pop()}`, u);
    t += 0.7 + (i % 3) * 0.25;
  });
  evs.forEach((e, i) => {
    push(4 + i * 1.6 - 0.4, e.url.includes('lu.ma') || e.url.includes('luma.com') ? 'Luma events' : 'Hackathon pages', `Reading ${e.name}`, e.url, 'running');
    push(4 + i * 1.6 + 0.8, e.url.includes('lu.ma') || e.url.includes('luma.com') ? 'Luma events' : 'Hackathon pages', `${e.name}: ${full.edges.filter((x) => x.dst.id === e.id).length} people`, e.url);
  });
  ['"' + me.name + '" hackathon', '"' + me.name + '" Toronto', 'Stan HQ team', 'Northwind Labs team'].forEach((q, i) =>
    push(9 + i * 4.5, 'Web search', `Searching ${q}`, null),
  );
  for (const pl of Object.values(full.places)) push((reveal.get(pl.id) ?? 20) + 1.2, 'Place research', `Who runs ${pl.name}`, `https://${slug(pl.name)}.example.com/team`);
  ['Event recaps', 'Event recaps', 'GitHub', 'Event recaps'].forEach((a, i) =>
    push(16 + i * 5, a, a === 'GitHub' ? 'Read 6 collaborators' : `Read a recap post`, a === 'GitHub' ? `https://github.com/${me.devpost}?tab=followers` : `https://medium.com/@toronto-builders/recap-${i}`),
  );
  push(39, 'Devpost profile', 'Finished', null);
  agents.sort((a, b) => a.t - b.t);
  return { full, reveal, agents };
}

interface Sess {
  name: string;
  createdAt: number;
  pickedAt: number | null;
  s: Script;
}
const sessions = new Map<string, Sess>();

function subgraph(sess: Sess): Graph {
  const g = sess.s.full;
  const el = sess.pickedAt == null ? -1 : clock.now - sess.pickedAt;
  const on = (id: string) => (sess.s.reveal.get(id) ?? 1e9) <= el;
  const f = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => on(k)));
  return { meId: g.meId, people: f(g.people), events: f(g.events), places: f(g.places), edges: g.edges.filter((e) => on(e.src.id) && on(e.dst.id)) };
}

const wait = (s: number) => new Promise<void>((r) => clock.after(s, r));

export const fixtureApi: RoomsApi = {
  async createSession({ name, acceptedTerms }) {
    if (!acceptedTerms || name.trim().length < 2) throw new Error('400');
    await wait(0.25);
    const id = 'fx-' + Math.floor(Math.random() * 1e9).toString(36);
    sessions.set(id, { name: name.trim(), createdAt: clock.now, pickedAt: null, s: script(build(name.trim())) });
    return { sessionId: id };
  },
  async candidates(id) {
    const sess = sessions.get(id)!;
    if (clock.now - sess.createdAt < 2.2) return { status: 'pending', candidates: [] };
    const n = sess.name;
    const u = slug(n).replace(/-/g, '');
    const c: Candidate[] = [
      { id: 'c1', name: n, photoUrl: null, headline: 'Builder · Toronto · 9 hackathons', devpost: u, github: u, sources: [`https://devpost.com/${u}`, `https://github.com/${u}`] },
      { id: 'c2', name: n, photoUrl: 'https://randomuser.me/api/portraits/men/71.jpg', headline: 'Data analyst · Calgary', devpost: u + '2', github: null, sources: [`https://devpost.com/${u}2`] },
      { id: 'c3', name: n, photoUrl: 'https://randomuser.me/api/portraits/women/33.jpg', headline: 'Student · McGill', devpost: null, github: u + '-mtl', sources: [`https://github.com/${u}-mtl`] },
      { id: 'empty', name: n, photoUrl: null, headline: null, devpost: null, github: null, sources: [], empty: true },
    ];
    return { status: 'ready', candidates: c };
  },
  async pick(id, candidateId) {
    const sess = sessions.get(id)!;
    await wait(0.2);
    sess.pickedAt = clock.now;
    if (candidateId === 'empty') {
      // only "me" exists: no research, nothing else revealed
      sess.s.reveal = new Map([[sess.s.full.meId, 0]]);
      sess.s.agents = [{ t: 0.3, agent: 'Web search', status: 'done', message: 'No public profiles linked yet', url: null }];
    }
  },
  async graph(id) {
    await wait(0.05);
    return structuredClone(subgraph(sessions.get(id)!));
  },
  stream(id, after, h: StreamHandlers) {
    const sess = sessions.get(id)!;
    const cancels: (() => void)[] = [];
    const start = () => {
      const t0 = sess.pickedAt!;
      let seq = 0;
      const items = [...sess.s.reveal.entries()].sort((a, b) => a[1] - b[1]);
      const all: { t: number; fire: (seq: number) => void }[] = [
        ...sess.s.agents.map((a) => ({ t: a.t, fire: (q: number) => h.agent({ seq: q, at: new Date().toISOString(), agent: a.agent, status: a.status, message: a.message, url: a.url }) })),
        ...items.map(([nodeId, t]) => {
          const g = sess.s.full;
          const kind = g.people[nodeId] ? 'person' : g.events[nodeId] ? 'event' : 'place';
          return { t, fire: (q: number) => h.item({ seq: q, kind, nodeId } as ItemMsg) };
        }),
      ].sort((a, b) => a.t - b.t);
      for (const x of all) {
        const q = ++seq;
        if (q <= after) continue;
        cancels.push(clock.after(Math.max(0, t0 + x.t - clock.now), () => x.fire(q)));
      }
    };
    // the stream may open before the pick lands: wait for it, then schedule everything once
    let started = false;
    const poll = () => {
      if (started) return;
      if (sess.pickedAt != null) { started = true; start(); } else cancels.push(clock.after(0.2, poll));
    };
    poll();
    return () => { started = true; cancels.forEach((c) => c()); };
  },
  async stats() {
    const base = 41 + sessions.size;
    const running = [...sessions.values()].some((s) => s.pickedAt != null && clock.now - s.pickedAt < 39);
    const t = clock.now;
    return { sessions: base, agentsRunning: running ? 18 + Math.round(6 * Math.sin(t / 3) + 6) : 3, pagesRead: 12840 + Math.floor(t * 7.3) };
  },
};
