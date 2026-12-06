/** "1 event", "2 events"; irregular plurals passed in. */
export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;

/** Agent messages without the queue's own bookkeeping ("(already researched)", "(cached)", …). */
const ONE: Record<string, string> = { matches: 'match', people: 'person', hackathons: 'hackathon', projects: 'project', events: 'event', pages: 'page', teammates: 'teammate', profiles: 'profile', places: 'place', sources: 'source', results: 'result', rooms: 'room' };
/** "1 hackathons" → "1 hackathon", also across a word in between ("1 Devpost projects"). */
const singular = (m: string) => m.replace(/\b1 (\w+ )?(\w+)\b/g, (all, mid: string | undefined, w: string) => (ONE[w.toLowerCase()] ? `1 ${mid ?? ''}${ONE[w.toLowerCase()]}` : all));
export const cleanMsg = (m: string) =>
  singular(m).replace(/\s*\((?:already [^)]*|cached[^)]*|skipp[^)]*|depth[^)]*|retry[^)]*|dedup[^)]*)\)/gi, '').replace(/\s{2,}/g, ' ').trim();

/** Markdown taken out of a profile line ("# Hi, I'm Omid 👋" -> "Hi, I'm Omid 👋"); the same rule as core's cardText. */
export function cardText(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '').replace(/(\*\*|__|~~|`{1,3})/g, '').replace(/\s+/g, ' ').trim();
  return t || null;
}

/** A headline or role only when it is plain text: never a raw array, JSON or a row of emoji. */
export function plain(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim();
  if (!t || /^[[{(]/.test(t) || /[[\]{}]/.test(t) || /^(null|undefined|n\/a)$/i.test(t)) return null;
  const letters = (t.match(/\p{L}/gu) ?? []).length;
  return letters >= Math.min(3, t.length) && letters / t.length > 0.4 ? t : null;
}

/** a name with zero-width and other invisible characters taken out; empty means nothing a person can read */
export const visibleName = (n: string | null | undefined): string => (n ?? '').replace(/[­͏ᅟᅠ᠎​-‏‪-‮⁠-⁯ㅤ﻿\s]+/g, ' ').trim();
