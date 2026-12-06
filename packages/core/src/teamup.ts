import { knowsWhy, sharedHistory } from './graph';
import { torontoDateTime } from './cityq';
import type { Block } from './blocks';
import type { Graph, Event, Person } from './types';

const STOP = new Set(['the', 'a', 'an', 'at', 'for', 'in', 'of', 'my', 'next']);

/** The event named at the end of "Who should I team with at X?", from the graph, or null when it is not there. */
export function eventFromTeamUp(g: Graph, text: string): Event | null {
  const m = /(?:\bat|\bfor|\bin)\s+(.+?)\s*[?.!]*$/i.exec(text.trim());
  if (!m) return null;
  const words = m[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
  if (!words.length) return null;
  const hits = Object.values(g.events).filter((e) => words.every((w) => e.name.toLowerCase().includes(w)));
  // on now or coming up first (a team-up is for the next one), then the shortest name
  const now = Date.now();
  const live = (e: Event) => (Date.parse(e.endsAt ?? e.startsAt ?? '') >= now ? 0 : 1);
  const best = hits.sort((x, y) => live(x) - live(y) || x.name.length - y.name.length)[0] ?? null;
  // only an ended one in your graph: the model path looks up the current edition (which may not be on your map yet)
  return best && live(best) === 0 ? best : null;
}

const first = (n: string) => n.split(' ')[0];
const titlesOf = (g: Graph, id: string): string[] => {
  const out = new Set<string>();
  for (const e of g.edges) if (e.kind === 'attended' && e.src.id === id) { const t = /^Submitted "([^"]+)"/.exec(e.evidence)?.[1]; if (t) out.add(t); }
  return [...out].slice(0, 2);
};

/** A fixed-structure team-up answer built in code: one lead sentence, then "Hosts", "At <event>" and "From your past hackathons". */
export function teamUpBlocks(g: Graph, ev: Event, now = Date.now()): Block[] {
  const why = knowsWhy(g);
  const hosts = new Map<string, string>(), attendees = new Map<string, string>();
  const url = (id: string) => g.edges.find((e) => e.dst.id === ev.id && e.src.id === id)?.sourceUrl ?? ev.url;
  for (const e of g.edges) {
    if (e.dst.kind !== 'event' || e.dst.id !== ev.id || e.src.kind !== 'person' || e.src.id === g.meId || !(e.src.id in g.people)) continue;
    if (e.kind === 'hosted') hosts.set(e.src.id, e.evidence);
    else if (e.kind === 'attended') attendees.set(e.src.id, e.evidence);
  }
  for (const id of hosts.keys()) attendees.delete(id);
  const cache = new Map<string, ReturnType<typeof sharedHistory>>();
  const shared = (id: string) => cache.get(id) ?? (cache.set(id, sharedHistory(g, g.meId, id)), cache.get(id)!);
  const line = (id: string, role: string | null) => {
    const h = shared(id);
    const built = h.projects.slice(0, 2).map((x) => x.title);
    const bits = [
      role,
      built.length ? `Built ${built.join(' and ')} with you` : why.get(id) ?? null,
      h.events.length ? `${h.events.length} event${h.events.length === 1 ? '' : 's'} together` : null,
      !built.length && !why.has(id) && titlesOf(g, id).length ? `built ${titlesOf(g, id).join(' and ')}` : null,
    ].filter(Boolean);
    return { personId: id, reason: (bits.join('; ') || 'Named at this event') + '.', sourceUrl: url(id) };
  };
  // Real shared projects first, then real shared events, then known tie, then name (same order as "Who have I built the most with?").
  const rank = (ids: string[]) => ids.sort((x, y) => shared(y).projects.length - shared(x).projects.length || shared(y).events.length - shared(x).events.length || Number(why.has(y)) - Number(why.has(x)) || g.people[x].name.localeCompare(g.people[y].name));
  const hostIds = rank([...hosts.keys()]);
  const attIds = rank([...attendees.keys()]).slice(0, 8);
  // Only people the asker really built something with (not meetup hosts or co-attendees).
  const past = rank([...why.keys()].filter((id) => !hosts.has(id) && !attendees.has(id) && id in g.people && shared(id).projects.length > 0)).slice(0, 5);

  const start = ev.startsAt ? Date.parse(ev.startsAt) : NaN;
  const end = ev.endsAt ? Date.parse(ev.endsAt) : start + (ev.kind === 'hackathon' ? 48 : 4) * 3600_000;
  const when = ev.startsAt ? torontoDateTime(ev.startsAt, ev.endsAt) : null;
  const status = !Number.isFinite(start) ? `${ev.name} has no date yet.` : now >= start && now <= end ? `${ev.name} is on now.` : now < start ? `${ev.name} is on ${when}.` : `${ev.name} was on ${when}, so it has already happened.`;
  const reg = ev.attendeeCount && ev.attendeeCount > 0 ? ev.attendeeCount : null;
  const detail = attendees.size
    ? `${attendees.size} ${attendees.size === 1 ? 'person is' : 'people are'} named there; the ones closest to you come first.`
    : `${reg ? `${reg} are registered but only` : 'Only'} ${hosts.size === 1 ? 'the host is' : `the ${hosts.size === 2 ? 'two' : hosts.size} hosts are`} named publicly${past.length ? ', so start with people from your past hackathons.' : '.'}`;
  const blocks: Block[] = [{ type: 'text', text: `${status} ${detail}` }];
  if (hostIds.length) blocks.push({ type: 'people', title: 'Hosts', people: hostIds.map((id) => line(id, 'Host')) });
  if (attIds.length) blocks.push({ type: 'people', title: `At ${ev.name}`, people: attIds.map((id) => line(id, null)) });
  if (past.length) blocks.push({ type: 'people', title: 'From your past hackathons', people: past.map((id) => line(id, null)) });
  return blocks;
}

/** Every answer starts with a text block: when the first block is not text, a one-sentence lead is built from the blocks themselves. */
export function ensureLead(blocks: Block[], g?: Graph): Block[] {
  if (!blocks.length || blocks[0].type === 'text') return blocks;
  const b = blocks[0];
  const names = (ids: string[]) => ids.slice(0, 3).map((id) => first(g?.people[id]?.name ?? 'someone')).join(', ');
  const text =
    b.type === 'people' ? `${b.people.length} ${b.people.length === 1 ? 'person' : 'people'} to look at, starting with ${names(b.people.map((p) => p.personId))}.`
    : b.type === 'door' ? (() => { const n = b.door.known.length + b.door.oneHop.length + b.door.outside.length; return `${n} ${n === 1 ? 'person' : 'people'} can open it: ${b.door.known.length} you know, ${b.door.oneHop.length} one hop away.`; })()
    : b.type === 'schedule' ? `${b.items.length} event${b.items.length === 1 ? '' : 's'}, starting with ${g?.events[b.items[0]?.eventId]?.name ?? 'the next one'}.`
    : b.type === 'cityEvents' ? `${b.events.length} event${b.events.length === 1 ? '' : 's'}, starting with ${b.events[0]?.name ?? 'the next one'}.`
    : b.type === 'list' ? `${b.title}.`
    : b.type === 'draft' ? `A draft to ${first(g?.people[b.toId]?.name ?? 'them')}, for you to review before sending.`
    : b.type === 'intro' ? `${g?.people[b.personId]?.name ?? 'This person'}, and how you are connected.`
    : b.type === 'event' ? `${g?.events[b.eventId]?.name ?? 'This event'}.`
    : b.type === 'place' ? `${g?.places[b.placeId]?.name ?? 'This place'}.`
    : b.type === 'path' ? `Your route to ${g?.people[b.toId]?.name ?? 'them'}.`
    : b.type === 'passes' ? `${b.passes.length} StreetPass pass${b.passes.length === 1 ? '' : 'es'}.`
    : b.type === 'flyTo' ? 'Showing it on the map.'
    : 'Here is the answer.';
  return [{ type: 'text', text }, ...blocks];
}
