/**
 * The companion's first message: a lead line and the doors it can open for you right now.
 *
 * Contract (served by the data side): GET /api/sessions/:id/briefing ->
 *   { lead, doors: { id, title, kind, why, via?, tier, ask, ref }[], blocks, chips: { label, ask }[] }
 * Until that endpoint exists (or when it fails) the same shape is built here from the loaded graph.
 * Pure: type imports only, so it runs under plain `node --test`.
 */
import type { Graph, NodeRef } from '@rooms/core';

export type DoorKind = 'event' | 'person' | 'company' | 'niche' | 'pass';
export type DoorTier = 'known' | 'oneHop' | 'outside';

export interface BriefDoor {
  id: string;
  title: string;
  kind: DoorKind;
  why: string;
  via?: { personId: string; name: string };
  tier: DoorTier;
  ask: string;
  ref?: NodeRef;
  /** the server's button label ("Ask Aathithya for the intro") */
  action?: string;
  /** "On now", "Dec 15" */
  when?: string | null;
  /** a StreetPass sample pass (demo data): marked in the UI */
  sample?: boolean;
}

export interface Briefing {
  lead: string;
  doors: BriefDoor[];
  /** answer blocks the server may add under the lead (rendered by the catalog when present) */
  blocks: unknown[];
  chips: { label: string; ask: string }[];
  /** the companion's second line, from the server ("138 agents read 16 sources and found …") */
  stats?: string | null;
  /** where it came from: the server, or built here from the graph */
  source: 'server' | 'local';
}

const KINDS: DoorKind[] = ['event', 'person', 'company', 'niche', 'pass'];
const TIERS: DoorTier[] = ['known', 'oneHop', 'outside'];
const REF_KINDS = ['person', 'event', 'place', 'company', 'niche'];
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Accepts whatever the endpoint sent and keeps only what can be shown; null when nothing usable. */
export function normalizeBriefing(raw: unknown): Briefing | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const doors: BriefDoor[] = [];
  for (const [i, d] of (Array.isArray(r.doors) ? r.doors : []).entries()) {
    if (!d || typeof d !== 'object') continue;
    const o = d as Record<string, unknown>;
    const title = str(o.title);
    const ask = str(o.ask);
    if (!title || !ask) continue;
    const via = o.via && typeof o.via === 'object' ? (o.via as Record<string, unknown>) : null;
    const ref = o.ref && typeof o.ref === 'object' ? (o.ref as Record<string, unknown>) : null;
    doors.push({
      id: str(o.id) ?? `d${i}`,
      title,
      kind: KINDS.includes(o.kind as DoorKind) ? (o.kind as DoorKind) : 'event',
      why: str(o.why) ?? '',
      ...(via && str(via.name) ? { via: { personId: str(via.personId) ?? '', name: str(via.name)! } } : {}),
      tier: TIERS.includes(o.tier as DoorTier) ? (o.tier as DoorTier) : 'outside',
      ask,
      ...(ref && str(ref.id) && REF_KINDS.includes(ref.kind as string) ? { ref: { kind: ref.kind as NodeRef['kind'], id: str(ref.id)! } } : {}),
      ...(str(o.action) ? { action: str(o.action)! } : {}),
      ...(str(o.when) ? { when: str(o.when) } : {}),
      ...(o.sample === true ? { sample: true } : {}),
    });
  }
  const chips = (Array.isArray(r.chips) ? r.chips : [])
    .map((c) => (c && typeof c === 'object' ? { label: str((c as Record<string, unknown>).label), ask: str((c as Record<string, unknown>).ask) } : null))
    .filter((c): c is { label: string; ask: string } => !!c?.label && !!c.ask);
  const lead = str(r.lead);
  if (!lead && !doors.length) return null;
  // a chip that only repeats a door's own question is left out (the tile already asks it)
  const asks = new Set(doors.map((d) => d.ask));
  return { lead: lead ?? 'Here are the doors you are closest to.', doors: doors.slice(0, 6), blocks: Array.isArray(r.blocks) ? r.blocks : [], chips: chips.filter((c) => !asks.has(c.ask)).slice(0, 4), stats: str(r.stats), source: 'server' };
}

const first = (n: string) => n.split(/\s+/)[0];
const time = (s: string | null) => (s ? Date.parse(s) : NaN);

/** Built in the browser from the graph: what is on now, the next rooms, a one-hop person, a company, your closest teammate. */
export function buildBriefing(g: Graph, now = Date.now()): Briefing {
  const me = g.meId;
  const attended = new Map<string, Set<string>>(); // person -> events
  const attendees = new Map<string, Set<string>>(); // event -> people
  const mates = new Map<string, Map<string, string>>(); // person -> person -> evidence
  const add = (m: Map<string, Set<string>>, k: string, v: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v);
  for (const e of g.edges) {
    if ((e.kind === 'attended' || e.kind === 'hosted') && e.src.kind === 'person' && e.dst.kind === 'event') {
      add(attended, e.src.id, e.dst.id);
      add(attendees, e.dst.id, e.src.id);
    } else if (e.kind === 'teammate' && e.src.kind === 'person' && e.dst.kind === 'person') {
      (mates.get(e.src.id) ?? mates.set(e.src.id, new Map()).get(e.src.id)!).set(e.dst.id, e.evidence);
      (mates.get(e.dst.id) ?? mates.set(e.dst.id, new Map()).get(e.dst.id)!).set(e.src.id, e.evidence);
    }
  }
  const mine = attended.get(me) ?? new Set<string>();
  const myMates = mates.get(me) ?? new Map<string, string>();
  const known = new Set<string>(myMates.keys());
  for (const ev of mine) for (const p of attendees.get(ev) ?? []) known.add(p);
  known.delete(me);
  const person = (id: string) => g.people[id];
  /** the strongest person you know at an event, else someone a teammate built with */
  const routeInto = (evId: string): { tier: DoorTier; via?: { personId: string; name: string } } => {
    const there = [...(attendees.get(evId) ?? [])].filter((p) => p !== me && person(p));
    const k = there.filter((p) => myMates.has(p)).concat(there.filter((p) => known.has(p) && !myMates.has(p)));
    if (k.length) return { tier: 'known', via: { personId: k[0], name: person(k[0]).name } };
    for (const p of there) for (const m of mates.get(p)?.keys() ?? []) if (myMates.has(m) && person(m)) return { tier: 'oneHop', via: { personId: m, name: person(m).name } };
    return { tier: 'outside' };
  };

  const doors: BriefDoor[] = [];
  const evs = Object.values(g.events);
  // 1. on right now (yours first)
  const on = evs
    .filter((e) => { const s = time(e.startsAt); if (!Number.isFinite(s) || s > now) return false; const end = e.endsAt ? time(e.endsAt) : s + 48 * 3600e3; return end >= now; })
    .sort((a, b) => Number(mine.has(b.id)) - Number(mine.has(a.id)) || (b.startsAt ?? '').localeCompare(a.startsAt ?? ''))[0];
  if (on) {
    const n = on.attendeeCount ?? attendees.get(on.id)?.size ?? 0;
    doors.push({ id: 'on-' + on.id, title: on.name, kind: 'event', tier: mine.has(on.id) ? 'known' : routeInto(on.id).tier,
      why: `On now${n > 2 ? `, ${n} registered` : ''}. Start with the people you have built with.`,
      ask: `Who should I team with at ${on.name}?`, ref: { kind: 'event', id: on.id } });
  }
  // 2. hackathons you have not been to: coming up first, then the ones your people know best
  const rooms = evs
    .filter((e) => e.kind === 'hackathon' && e.id !== on?.id && !mine.has(e.id))
    .map((e) => ({ e, r: routeInto(e.id), t: time(e.startsAt) }))
    .filter((x) => x.r.tier !== 'outside')
    .sort((a, b) => Number(b.t > now) - Number(a.t > now) || Number(b.r.tier === 'known') - Number(a.r.tier === 'known') || (attendees.get(b.e.id)?.size ?? 0) - (attendees.get(a.e.id)?.size ?? 0));
  for (const { e, r } of rooms.slice(0, 2)) {
    doors.push({ id: 'ev-' + e.id, title: e.name, kind: 'event', tier: r.tier, via: r.via,
      why: r.tier === 'known' ? `${first(r.via!.name)} was there and can vouch for you.` : `${first(r.via!.name)} built with someone who was there.`,
      ask: `Who can get me into ${e.name}?`, ref: { kind: 'event', id: e.id } });
  }
  // 3. someone a teammate built with whom you have not met
  let hop: { id: string; via: string } | null = null;
  for (const m of myMates.keys()) for (const b of mates.get(m)?.keys() ?? []) if (!hop && b !== me && !known.has(b) && person(b) && person(m)) hop = { id: b, via: m };
  if (hop) {
    const p = person(hop.id), v = person(hop.via);
    doors.push({ id: 'pe-' + p.id, title: p.name, kind: 'person', tier: 'oneHop', via: { personId: v.id, name: v.name },
      why: `${first(v.name)} ${(mates.get(v.id)?.get(p.id) ?? 'built with them').replace(/^Built\b/, 'built').replace(/ together$/, ` with ${first(p.name)}`)}.`,
      ask: `How do I get introduced to ${p.name}?`, ref: { kind: 'person', id: p.id } });
  }
  // 4. the company with the most public ties, routed through someone you know when there is one
  const ties = new Map<string, string[]>();
  for (const e of g.edges) if ((e.kind === 'works_at' || e.kind === 'role_at') && e.dst.kind === 'place' && e.src.kind === 'person') (ties.get(e.dst.id) ?? ties.set(e.dst.id, []).get(e.dst.id)!).push(e.src.id);
  const co = [...ties]
    .filter(([id]) => g.places[id] && /company|office|startup|employer/i.test(g.places[id].kind))
    .map(([id, ps]) => ({ id, ps, k: ps.filter((p) => known.has(p)).length }))
    .sort((a, b) => b.k - a.k || b.ps.length - a.ps.length)[0];
  if (co) {
    const pl = g.places[co.id];
    const k = co.ps.find((p) => known.has(p) && person(p));
    doors.push({ id: 'co-' + pl.id, title: pl.name, kind: 'company', tier: k ? 'known' : 'outside', ...(k ? { via: { personId: k, name: person(k).name } } : {}),
      why: k ? `${first(person(k).name)} has a public tie there.` : `${co.ps.length} ${co.ps.length === 1 ? 'person has' : 'people have'} a public role there.`,
      ask: `Who can get me hired at ${pl.name}?`, ref: { kind: 'place', id: pl.id } });
  }
  // 5. the teammate you have built the most with
  const top = [...myMates.keys()].filter((id) => person(id))
    .map((id) => ({ id, n: [...(attended.get(id) ?? [])].filter((e) => mine.has(e)).length }))
    .sort((a, b) => b.n - a.n)[0];
  if (top && doors.length < 5) {
    const p = person(top.id);
    doors.push({ id: 'tm-' + p.id, title: p.name, kind: 'person', tier: 'known',
      why: `${myMates.get(p.id) ?? 'Built together'}${top.n > 1 ? `, ${top.n} events together` : ''}.`.replace(/\.\./, '.'),
      ask: 'Who have I built the most with?', ref: { kind: 'person', id: p.id } });
  }

  const name = person(me)?.name ? first(person(me).name) : 'Hi';
  const opened = doors.filter((d) => d.tier !== 'outside').length;
  const count = Math.min(5, opened || doors.length);
  const found = `I found ${count} door${count === 1 ? '' : 's'} you can open through people you already know.`;
  // a thin world gets an honest line and the way to add more
  const more = doors.length < 3 ? ' To find more, paste a Luma or Devpost link for an event you went to.' : '';
  const lead = doors.length
    ? `${name}, ${on ? `${on.name} is on now. ` : ''}${found}${more}`
    : `${name}, I could not find a door yet. Paste a Luma or Devpost link for an event you went to, and I will look at who was there.`;
  return {
    lead,
    doors: doors.slice(0, 5),
    blocks: [],
    chips: [
      { label: "What's coming up?", ask: "What's coming up?" },
      { label: 'Who have I built the most with?', ask: 'Who have I built the most with?' },
      { label: 'Who did I meet today?', ask: 'Who did I meet today?' },
    ],
    source: 'local',
  };
}

/**
 * One look at the server's briefing: the briefing when it is ready, 'pending' while the session is still
 * being built (the server answers `{ ready: false }`), null when the endpoint failed or sent nothing usable.
 */
export async function fetchBriefing(sessionId: string, fetcher: typeof fetch = fetch): Promise<Briefing | 'pending' | null> {
  try {
    const res = await fetcher(`/api/sessions/${encodeURIComponent(sessionId)}/briefing`);
    if (!res.ok) return null;
    const j: unknown = await res.json();
    if (j && typeof j === 'object' && (j as { ready?: unknown }).ready === false) return 'pending';
    return normalizeBriefing(j);
  } catch { return null; }
}

/** The doors' identity, to tell a real change from the same doors served again. */
export const doorIds = (b: Briefing) => b.doors.map((d) => d.id).join('|');

/** Everything shown from a briefing: a new revision with the same doors can still change the lead's
 * count, the stats or a door's tier and line. */
export const briefingSig = (b: Briefing) => JSON.stringify([b.lead, b.stats ?? null, b.doors, b.chips]);
