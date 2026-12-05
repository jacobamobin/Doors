/**
 * Answers composed from the session graph in the browser, in the same typed block contract the
 * chat route streams. Used with `?fixture=1`, and as the fallback when /api/chat is not reachable.
 * Only ids that exist in the graph are ever used.
 */
import type { Graph, NodeRef } from '@rooms/core';
import { computeDoor, pathBetween, sharedHistory, type DoorRow } from '@rooms/core/src/graph';
import { eventTime, knows, sharedEvents, type Index } from '@/state/graph';
import type { Block, ChatAnswer, Step } from './blocks';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const first = (n: string) => n.trim().split(/\s+/)[0];
const P = (id: string): NodeRef => ({ kind: 'person', id });

function findPlace(g: Graph, q: string) {
  const t = norm(q);
  let best: { id: string; score: number } | null = null;
  for (const p of Object.values(g.places)) {
    if (NOT_VENUE.test(p.kind.trim())) continue;
    const n = norm(p.name);
    const f = n.split(' ')[0];
    const score = t.includes(n) ? 3 : f.length > 2 && t.split(' ').includes(f) ? 2 : 0;
    if (score && (!best || score > best.score)) best = { id: p.id, score };
  }
  return best?.id ?? null;
}

function findPerson(g: Graph, q: string) {
  const t = ' ' + norm(q) + ' ';
  const ps = Object.values(g.people).filter((p) => p.id !== g.meId && norm(p.name).length > 1);
  return ps.find((p) => t.includes(' ' + norm(p.name) + ' '))?.id ?? ps.find((p) => norm(p.name).split(' ')[0].length > 2 && t.includes(' ' + norm(p.name).split(' ')[0] + ' '))?.id ?? null;
}

function findEvent(g: Graph, q: string) {
  const t = norm(q);
  return Object.values(g.events).find((e) => norm(e.name).length > 3 && t.includes(norm(e.name)))?.id ?? null;
}

const NOT_VENUE = /^(city|town|village|hamlet|suburb|quarter|neighbou?rhood|borough|state|province|country|county|region|municipality|administrative|locality|island|defibrillator|bench)$/i;

const isCompany = (g: Graph, id: string) => /company|office|startup|employer/i.test(g.places[id]?.kind ?? '');

export interface LocalChat {
  steps: Step[];
  answer: ChatAnswer;
}

const dress = (g: Graph, rows: DoorRow[]) =>
  rows.filter((r) => g.people[r.personId]).map((r) => ({ ...r, person: g.people[r.personId], viaPerson: r.via ? g.people[r.via] ?? null : null }));

export function doorBlocks(g: Graph, placeId: string): Block[] {
  const d = computeDoor(g, { kind: 'place', id: placeId });
  return [
    { type: 'place', placeId, note: null },
    { type: 'door', door: { target: { kind: 'place', id: placeId }, known: dress(g, d.known), oneHop: dress(g, d.oneHop), outside: dress(g, d.outside), researching: false } },
  ];
}

export function doorMode(g: Graph, target: NodeRef, q = ''): 'in' | 'hired' {
  return /hire|hired|job|role|work at/.test(q.toLowerCase()) || (target.kind === 'place' && isCompany(g, target.id)) ? 'hired' : 'in';
}

function intro(g: Graph, personId: string): Block {
  const history = sharedHistory(g, g.meId, personId);
  const path = history.events.length ? null : pathBetween(g, g.meId, personId, 3);
  const p = g.people[personId];
  const why = history.projects[0]
    ? `You built ${history.projects[0].title} together${history.lastSeen ? ` at ${history.lastSeen.name}` : ''}.`
    : history.lastSeen
      ? `You were both at ${history.lastSeen.name}${history.events.length > 1 ? `, and ${history.events.length - 1} more room${history.events.length > 2 ? 's' : ''} before that` : ''}.`
      : path
        ? `You haven't met yet. ${first(g.people[path[0].personId]?.name ?? 'A friend')} can introduce you.`
        : `${first(p.name)} is in your wider network, but no shared room yet.`;
  return { type: 'intro', personId, why, history, path };
}

export function chatLocal(query: string, chips: NodeRef[], g: Graph, ix: Index): LocalChat {
  const q = norm(query);
  const steps: Step[] = [{ tool: 'graph', label: 'Reading your rooms', nodes: [P(g.meId)] }];
  const people = chips.filter((c) => c.kind === 'person');
  const done = (blocks: Block[], followUps: string[]): LocalChat => ({ steps, answer: { blocks, followUps } });

  if (people.length >= 2) {
    const [a, b] = people;
    const path = pathBetween(g, a.id, b.id, 4);
    steps.push({ tool: 'path', label: `Tracing ${first(g.people[a.id]?.name ?? '')} to ${first(g.people[b.id]?.name ?? '')}`, nodes: [a, b, ...(path ?? []).map((s) => P(s.personId))] });
    if (!path) return done([{ type: 'text', text: 'No chain of teammates links them within four hops yet.' }], []);
    return done(
      [{ type: 'text', text: `${path.length} hop${path.length === 1 ? '' : 's'}, every link a project built together.` }, { type: 'path', toId: b.id, steps: a.id === g.meId ? path : [{ personId: a.id, evidence: '', sourceUrl: '' }, ...path] }],
      [`Draft an intro to ${first(g.people[b.id].name)}`],
    );
  }

  if (!chips.length && /team|who should i|build with|work with/.test(q)) {
    const now = Date.now();
    const hack = Object.values(g.events).filter((e) => e.kind === 'hackathon' && eventTime(g, e.id) <= now + 864e5).sort((a, b) => eventTime(g, b.id) - eventTime(g, a.id))[0];
    if (hack) {
      const mates = ix.mates.get(g.meId) ?? new Map();
      const here = [...(ix.attendees.get(hack.id) ?? [])].filter((id) => id !== g.meId && !mates.has(id));
      const ranked = here
        .map((id) => ({ id, shared: sharedEvents(g, ix, g.meId, id).length, teams: ix.mates.get(id)?.size ?? 0 }))
        .sort((a, b) => b.shared - a.shared || b.teams - a.teams)
        .slice(0, 5);
      steps.push({ tool: 'event', label: `People at ${hack.name}`, nodes: [{ kind: 'event', id: hack.id }, ...here.slice(0, 12).map(P)] });
      steps.push({ tool: 'rank', label: "Ranking who's shipped the most", nodes: ranked.map((r) => P(r.id)) });
      return done(
        [
          { type: 'text', text: `${here.length} people at ${hack.name} you haven't built with yet. These have shipped the most.` },
          { type: 'people', title: '', people: ranked.map((r) => ({ personId: r.id, reason: `${g.people[r.id].headline ?? ''}${r.shared > 1 ? ` · ${r.shared} rooms with you` : ''}${r.teams ? ` · ${r.teams} past teammates` : ''}`, sourceUrl: hack.url })) },
          { type: 'event', eventId: hack.id, note: null },
        ],
        ranked[0] ? [`Tell me about ${first(g.people[ranked[0].id].name)}`] : [],
      );
    }
  }

  if (/built (the )?most|my teammates|built with most/.test(q)) {
    const count = new Map<string, Set<string>>();
    for (const e of g.edges) {
      if (e.kind !== 'teammate') continue;
      const o = e.src.id === g.meId ? e.dst.id : e.dst.id === g.meId ? e.src.id : null;
      if (o && g.people[o]) (count.get(o) ?? count.set(o, new Set()).get(o)!).add(e.sourceUrl);
    }
    const mates = [...count].map(([id, urls]) => ({ id, n: urls.size })).sort((a, b) => b.n - a.n).slice(0, 6);
    steps.push({ tool: 'teammates', label: 'Counting the projects you built together', nodes: mates.map((m) => P(m.id)) });
    if (!mates.length) return done([{ type: 'text', text: 'No shared projects found yet.' }], []);
    return done(
      [
        { type: 'text', text: `You have built with ${ix.mates.get(g.meId)?.size ?? 0} people. These are the ones you keep coming back to.` },
        { type: 'people', title: '', people: mates.map((m) => ({ personId: m.id, reason: `${m.n} project${m.n === 1 ? '' : 's'} together${g.people[m.id].headline ? ` · ${g.people[m.id].headline}` : ''}`, sourceUrl: null })) },
      ],
      [`Tell me about ${first(g.people[mates[0].id].name)}`],
    );
  }

  const chip = chips[0];
  const placeId = chip?.kind === 'place' ? chip.id : !chip ? findPlace(g, q) : null;
  if (placeId) {
    const pl = g.places[placeId];
    const d = computeDoor(g, { kind: 'place', id: placeId });
    steps.push({ tool: 'place', label: `Looking up ${pl.name}`, nodes: [{ kind: 'place', id: placeId }] });
    steps.push({ tool: 'door', label: 'Finding who has a tie to it', nodes: [...d.known, ...d.oneHop, ...d.outside].slice(0, 12).map((r) => P(r.personId)) });
    if (d.oneHop.length) steps.push({ tool: 'path', label: 'Checking who can introduce you', nodes: d.oneHop.slice(0, 6).flatMap((r) => (r.via ? [P(r.via)] : [])) });
    const n = d.known.length + d.oneHop.length + d.outside.length;
    return done(
      [
        { type: 'flyTo', ref: { kind: 'place', id: placeId } },
        { type: 'text', text: n ? `${n} ${n === 1 ? 'person has' : 'people have'} a public tie to ${pl.name}. Strongest first.` : `Nobody in your rooms has a public tie to ${pl.name} yet.` },
        ...doorBlocks(g, placeId),
      ],
      d.oneHop[0]?.via ? [`Draft a message to ${first(g.people[d.oneHop[0].via].name)}`, `Who else works near ${pl.name}?`] : [`Who else works near ${pl.name}?`],
    );
  }

  const personId = chip?.kind === 'person' ? chip.id : !chip ? findPerson(g, q) : null;
  if (personId && g.people[personId]) {
    const b = intro(g, personId);
    steps.push({ tool: 'person', label: `Looking up ${first(g.people[personId].name)}`, nodes: [P(personId)] });
    if (b.type === 'intro') {
      if (b.history.events.length) steps.push({ tool: 'history', label: `${b.history.events.length} room${b.history.events.length === 1 ? '' : 's'} in common`, nodes: b.history.events.map((e) => ({ kind: 'event' as const, id: e.eventId })) });
      if (b.path) steps.push({ tool: 'path', label: 'Finding the way in', nodes: b.path.map((s) => P(s.personId)) });
    }
    return done([{ type: 'flyTo', ref: P(personId) }, b], [`Who else did ${first(g.people[personId].name)} build with?`]);
  }

  const eventId = chip?.kind === 'event' ? chip.id : !chip ? findEvent(g, q) : null;
  if (eventId && g.events[eventId]) {
    const ev: NodeRef = { kind: 'event', id: eventId };
    const e = g.events[eventId];
    const k = knows(g, ix);
    const att = [...(ix.attendees.get(eventId) ?? [])].filter((id) => id !== g.meId && k.has(id));
    steps.push({ tool: 'event', label: `Opening ${e.name}`, nodes: [ev] });
    steps.push({ tool: 'people', label: 'Who you know there', nodes: att.slice(0, 10).map(P) });
    return done(
      [
        { type: 'flyTo', ref: ev },
        { type: 'event', eventId, note: null },
        { type: 'people', title: 'People you know who were there', people: att.slice(0, 5).map((id) => ({ personId: id, reason: g.people[id].headline ?? '', sourceUrl: e.url })) },
      ],
      ['Who should I team up with?'],
    );
  }

  if (/calendar|next|upcoming|coming up|this week|schedule/.test(q)) {
    const up = Object.values(g.events).filter((e) => eventTime(g, e.id) > Date.now()).sort((a, b) => eventTime(g, a.id) - eventTime(g, b.id));
    const k = knows(g, ix);
    steps.push({ tool: 'calendar', label: 'Checking what is coming up', nodes: up.map((e) => ({ kind: 'event' as const, id: e.id })) });
    if (!up.length) return done([{ type: 'text', text: 'Nothing upcoming yet. Paste a Luma link to add one.' }], []);
    return done(
      [
        { type: 'schedule', title: 'Coming up', items: up.slice(0, 4).map((e) => ({ eventId: e.id, peopleIds: [...(ix.attendees.get(e.id) ?? [])].filter((id) => k.has(id)).slice(0, 8) })) },
      ],
      [`Who's going to ${up[0].name}?`],
    );
  }

  return done([{ type: 'text', text: 'Ask about a person, an event or a place on the map, or drag one into the bar.' }], ['Who should I team up with?', "What's coming up?"]);
}

/**
 * The event that is on right now: started, and not yet ended (or, with no end time, started in the
 * last 48 h). Your own rooms win over others; among those, the one that started last.
 */
export function eventOnNow(g: Graph, now = Date.now()) {
  const mine = new Set(g.edges.filter((e) => e.kind === 'attended' && (e.src.id === g.meId || e.dst.id === g.meId)).map((e) => (e.src.id === g.meId ? e.dst.id : e.src.id)));
  const on = Object.values(g.events).filter((e) => {
    const s = e.startsAt ? Date.parse(e.startsAt) : NaN;
    if (!Number.isFinite(s) || s > now) return false;
    const end = e.endsAt ? Date.parse(e.endsAt) : s + 48 * 3600e3;
    return Number.isFinite(end) && end >= now;
  });
  on.sort((a, b) => Number(mine.has(b.id)) - Number(mine.has(a.id)) || (b.startsAt ?? '').localeCompare(a.startsAt ?? ''));
  return on[0] ?? null;
}
