// StreetPass rules with no database: how strong a pass is, and the line it adds as evidence. graph.ts and draft code use these.

export type PassStrength = 'brief' | 'talked' | 'hung out';

/** One StreetPass encounter between the graph's owner and someone else, as the graph carries it. */
export interface GraphPass {
  personId: string;
  eventId: string | null;
  eventName: string | null;
  placeName: string | null;
  firstAt: string;
  lastAt: string;
  minutes: number;
  count: number;
  /** Sample data seeded for a demo: never shown as a real record, and never part of `knows` outside StreetPass. */
  demo: boolean;
}

/**
 * Under 3 minutes is a brief pass. 3 to 20 minutes is "talked". More than 20 minutes, or three or more separate
 * times near each other the same day, is "hung out" (repeats only count once the time adds up to a real conversation).
 */
export function strengthOf(minutes: number, count: number): PassStrength {
  if (!(minutes >= 3)) return 'brief';
  if (minutes > 20 || count >= 3) return 'hung out';
  return 'talked';
}

/** Only a conversation-length pass is a tie (`knows`, routes, "we met at"); a brief one only ranks people. */
export const passIsTie = (p: Pick<GraphPass, 'minutes' | 'count'>) => strengthOf(p.minutes, p.count) !== 'brief';

const TZ = 'America/Toronto';
/** "Fri Dec 4" in Toronto time. */
export function passDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(+d) ? '' : new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }).format(d).replace(',', '');
}
/** "Friday" in Toronto time. */
export function passWeekday(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(+d) ? '' : new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long' }).format(d);
}
export const minutesLabel = (m: number) => (m < 1 ? 'under a minute' : `about ${Math.round(m)} min`);

/** "Crossed paths at HackAI Toronto @ StanHQ on Fri Dec 4, about 12 min (StreetPass)". */
export function passEvidence(p: GraphPass): string {
  const where = p.eventName ?? p.placeName ?? 'an event';
  return `Crossed paths at ${where} on ${passDay(p.firstAt)}, ${minutesLabel(p.minutes)} (StreetPass)`;
}
