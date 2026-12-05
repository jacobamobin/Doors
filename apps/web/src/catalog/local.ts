/**
 * Answers composed from the session graph in the browser, using only catalogue components and only
 * ids that exist in the graph. Used until the chat route (Task 11) streams its own specs.
 */
import type { Graph, NodeRef } from '@rooms/core';
import type { Part } from '@/state/store';
import { eventTime, knows, sharedEvents, type Index } from '@/state/graph';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function findPlace(g: Graph, q: string) {
  const t = norm(q);
  let best: { id: string; score: number } | null = null;
  for (const p of Object.values(g.places)) {
    const n = norm(p.name);
    const first = n.split(' ')[0];
    const score = t.includes(n) ? 3 : first.length > 2 && t.split(' ').includes(first) ? 2 : 0;
    if (score && (!best || score > best.score)) best = { id: p.id, score };
  }
  return best?.id ?? null;
}

function findPerson(g: Graph, q: string) {
  const t = ' ' + norm(q) + ' ';
  const ps = Object.values(g.people).filter((p) => p.id !== g.meId);
  return ps.find((p) => t.includes(' ' + norm(p.name) + ' '))?.id ?? ps.find((p) => t.includes(' ' + norm(p.name).split(' ')[0] + ' '))?.id ?? null;
}

const isCompany = (g: Graph, id: string) => /company|office|startup/i.test(g.places[id]?.kind ?? '');

export function resolveLocal(query: string, chips: NodeRef[], g: Graph, ix: Index): Part[] {
  const q = norm(query);
  const people = chips.filter((c) => c.kind === 'person');
  if (people.length >= 2) return [{ type: 'Lead', props: { text: 'The shortest chain of people who have worked together.' } }, { type: 'PathView', props: { from: people[0].id, to: people[1].id } }];
  if (chips.length === 1) {
    const c = chips[0];
    if (c.kind === 'person') return [{ type: 'IntroCard', props: { personId: c.id } }];
    if (c.kind === 'place') return doorFor(g, c.id, q);
    const att = [...(ix.attendees.get(c.id) ?? [])].filter((id) => id !== g.meId);
    const k = knows(g, ix);
    return [
      { type: 'EventCard', props: { eventId: c.id } },
      { type: 'PeopleRow', props: { title: 'People you know who were there', people: att.filter((id) => k.has(id)).slice(0, 5).map((id) => ({ personId: id, reason: g.people[id].headline ?? '' })) } },
    ];
  }
  if (/team|who should i|build with|work with/.test(q)) {
    // the current (most recent) hackathon: people there I have not built with yet
    const now = Date.now();
    const hack = Object.values(g.events).filter((e) => e.kind === 'hackathon' && eventTime(g, e.id) <= now + 864e5).sort((a, b) => eventTime(g, b.id) - eventTime(g, a.id))[0];
    if (hack) {
      const mates = ix.mates.get(g.meId) ?? new Map();
      const here = [...(ix.attendees.get(hack.id) ?? [])].filter((id) => id !== g.meId && !mates.has(id));
      const ranked = here
        .map((id) => ({ id, shared: sharedEvents(g, ix, g.meId, id).length, teams: ix.mates.get(id)?.size ?? 0 }))
        .sort((a, b) => b.shared - a.shared || b.teams - a.teams)
        .slice(0, 5);
      return [
        { type: 'Lead', props: { text: `${here.length} people at ${hack.name} you haven't built with yet. These have shipped the most.` } },
        { type: 'PeopleRow', props: { people: ranked.map((r) => ({ personId: r.id, reason: `${g.people[r.id].headline ?? ''}${r.shared > 1 ? ` · ${r.shared} rooms with you` : ''}${r.teams ? ` · ${r.teams} past teammates` : ''}`, sourceUrl: hack.url })) } },
        { type: 'EventCard', props: { eventId: hack.id } },
      ];
    }
  }
  if (/calendar|next|upcoming|coming up/.test(q)) {
    const up = Object.values(g.events).filter((e) => eventTime(g, e.id) > Date.now()).sort((a, b) => eventTime(g, a.id) - eventTime(g, b.id));
    if (up.length) {
      const k = knows(g, ix);
      const who = [...(ix.attendees.get(up[0].id) ?? [])].filter((id) => k.has(id));
      return [
        { type: 'EventCard', props: { eventId: up[0].id } },
        { type: 'PeopleRow', props: { title: 'Going, and you know them', people: who.slice(0, 5).map((id) => ({ personId: id, reason: g.people[id].headline ?? '', sourceUrl: up[0].url })) } },
      ];
    }
    return [{ type: 'Lead', props: { text: 'Nothing upcoming yet. Paste a Luma link to add one.' } }];
  }
  const place = findPlace(g, q);
  if (place) return doorFor(g, place, q);
  const person = findPerson(g, q);
  if (person) return [{ type: 'IntroCard', props: { personId: person } }];
  return [{ type: 'Lead', props: { text: 'Ask about a person, an event or a place on the map, or drag one into the bar.' } }];
}

function doorFor(g: Graph, placeId: string, q: string): Part[] {
  const mode = /hire|job|work|role/.test(q) || isCompany(g, placeId) ? 'hired' : 'in';
  return [
    { type: 'PlaceCard', props: { placeId } },
    { type: 'DoorAnswer', props: { target: { kind: 'place', id: placeId }, mode } },
  ];
}
