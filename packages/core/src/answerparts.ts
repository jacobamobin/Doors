// Small pure pieces of fast-path answers, kept here so they can be tested without a database.
import type { Block, DoorResponse } from './blocks';
import type { Attendee } from './citydb';

/** Company door lead. With nobody you know or one hop away, it says so and introduces the people who work there (the card lists them). */
export function companyLead(name: string, door: Pick<DoorResponse, 'known' | 'oneHop' | 'outside'>): string {
  const n = door.known.length + door.oneHop.length + door.outside.length;
  if (!n) return `I have no one linked to ${name} yet.`;
  if (!door.known.length && !door.oneHop.length) return `No one you know at ${name} yet. ${door.outside.length} ${door.outside.length === 1 ? 'person works' : 'people work'} there:`;
  return `${name}: ${door.known.length} ${door.known.length === 1 ? 'person' : 'people'} you know, ${door.oneHop.length} one hop away, ${door.outside.length} more there.`;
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
