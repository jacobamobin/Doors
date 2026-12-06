// Small pure pieces of fast-path answers, kept here so they can be tested without a database.
import type { Block, DoorResponse } from './blocks';
import type { Attendee } from './citydb';

const pl = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Company door lead, from the same counts the card and the stats strip show. Says who to start with when you know someone there, and how
 * many more used to work there or are joining (listed separately, never counted as working there).
 */
export function companyLead(name: string, door: Pick<DoorResponse, 'known' | 'oneHop' | 'outside'>, former = 0): string {
  const k = door.known.length, h = door.oneHop.length, n = k + h + door.outside.length;
  const fm = former ? ` ${pl(former, 'more person', 'more people')} used to work there or ${former === 1 ? 'is' : 'are'} about to join.` : '';
  if (!n) return `I have no one who works at ${name} now in the public pages I have read.${fm}`;
  if (!k && !h) return `No one you know works at ${name} yet; ${pl(n, 'person works', 'people work')} there, from their own public profiles.${fm}`;
  const firstName = (r: DoorResponse['known'][number] | undefined) => r?.person.name ?? '';
  const via = door.oneHop[0]?.viaPerson?.name;
  // known: start with them; one hop only: name both ends ("Megan Alvizo, through Ved Thakar")
  const start = k ? `start with ${firstName(door.known[0])}` : via ? `ask ${via} to introduce you to ${firstName(door.oneHop[0])}` : `start with ${firstName(door.oneHop[0])}`;
  return `${pl(n, 'person works', 'people work')} at ${name}: ${[k ? `${k} you know` : '', h ? `${h} one hop away` : ''].filter(Boolean).join(' and ')}, so ${start}.${fm}`;
}

/** Door lead for a place, event or person from the graph: the counts, and who to start with. */
export function doorLead(g: { people: Record<string, { name: string }> }, name: string, door: Pick<DoorResponse, 'known' | 'oneHop' | 'outside'>): string {
  const k = door.known.length, h = door.oneHop.length, o = door.outside.length;
  const parts = [k ? `${k} you know` : '', h ? `${h} one hop away` : '', o ? `${o} with a public role there` : ''].filter(Boolean);
  const start = door.known[0] ? g.people[door.known[0].personId]?.name : door.oneHop[0] ? g.people[door.oneHop[0].via ?? door.oneHop[0].personId]?.name : null;
  return `${pl(k + h + o, 'person', 'people')} can open ${name}: ${parts.join(', ')}.${start ? ` Start with ${start}.` : ''}`;
}

const ROLE_LINE = { host: 'Host', judge: 'Judge', participant: 'Has a project here', guest: 'Public guest' } as const;
/** "Who is at X": everyone the lead counts who is not already in the people list (people off your map included), as a list. */
export function attendeeOthers(attendees: Attendee[], listed: Set<string>, meId: string, total: number): Block | null {
  const rest = attendees.filter((x) => !listed.has(x.personId) && x.personId !== meId);
  if (!rest.length) return null;
  const items = rest.slice(0, 8).map((x) => ({ title: x.name, subtitle: x.role === 'guest' && x.evidence ? x.evidence : ROLE_LINE[x.role], url: x.url ?? (/^https?:/.test(x.source) ? x.source : null) }));
  const more = Math.max(rest.length, total - listed.size - (attendees.some((x) => x.personId === meId) ? 1 : 0)) - items.length;
  return { type: 'list', title: listed.size ? 'Also tied to it' : 'People tied to it', items, ...(more > 0 ? { more } : {}) };
}
