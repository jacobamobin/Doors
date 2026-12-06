// When an event is on: the one rule the home cards, the agenda and every chat answer use, so the card's "On now" and the chat never disagree.

export interface Timed { startsAt: string | null; endsAt: string | null; kind: string }

/** When it ends: its own end, else 48 h after the start for a hackathon and 4 h for anything else. NaN when undated. */
export const eventEnd = (e: Timed): number => (e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt ?? '') + (e.kind === 'hackathon' ? 48 : 4) * 3600_000);
/** Started and not yet ended. */
export const eventIsOn = (e: Timed, now = Date.now()): boolean => !!e.startsAt && Date.parse(e.startsAt) <= now && now <= eventEnd(e);
/** Ended (an undated event never has). */
export const eventEnded = (e: Timed, now = Date.now()): boolean => { const end = eventEnd(e); return Number.isFinite(end) && end < now; };
