import type { Person } from './types';

/** Keys that identify a person for certain. A name alone is never one. */
export function strongKeys(p: Partial<Person>): string[] {
  const out: string[] = [];
  if (p.devpost) out.push(`devpost:${p.devpost.toLowerCase()}`);
  if (p.github) out.push(`github:${p.github.toLowerCase()}`);
  if (p.lumaId) out.push(`luma:${p.lumaId.toLowerCase()}`);
  return out;
}

const FILL = ['photoUrl', 'headline', 'devpost', 'github', 'lumaId', 'x', 'instagram', 'email', 'site', 'publicRole'] as const;

export function mergePerson(existing: Person | null, incoming: Partial<Person>): Person {
  const base: Person = existing ?? {
    id: incoming.id ?? '', name: incoming.name ?? '', photoUrl: null, headline: null, devpost: null, github: null,
    lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null,
    confidence: incoming.confidence ?? 0.5, hidden: false,
  };
  const out: Person = { ...base };
  for (const f of FILL) if (out[f] == null && incoming[f] != null) out[f] = incoming[f] as never;
  if (!out.name && incoming.name) out.name = incoming.name;
  out.hidden = base.hidden || incoming.hidden === true;
  out.confidence = Math.max(base.confidence, incoming.confidence ?? 0);
  return out;
}

const cap = (w: string) => (w ? w[0].toUpperCase() + w.slice(1) : w);
const PARTICLES = new Set(['de', 'del', 'da', 'di', 'van', 'von', 'bin', 'al', 'la', 'le', 'dos', 'der']);
/** Title-case only names written entirely in lowercase; mixed-case names are kept (name particles like "de" stay lowercase after the first word). */
const title = (n: string) => {
  const lower = n === n.toLowerCase();
  const parts = n.split(' ');
  return parts.map((w, i) => {
    if (PARTICLES.has(w.toLowerCase()) && parts.length > 1) return i > 0 && i < parts.length - 1 ? w.toLowerCase() : i === parts.length - 1 ? cap(w.toLowerCase()) : w;
    return lower && /\p{L}/u.test(w) ? w.split(/([-'])/).map(cap).join('') : w;
  }).join(' ');
};

/**
 * Display name for a Devpost person. Devpost shows "username Surname" when someone has not set a first name: when the first word is the
 * username and it ends with (the start of) the surname, the first name is what is left ("isabellazhong Zhong" -> "Isabella Zhong").
 * All-lowercase names are title-cased. Anything else is left alone.
 */
export function tidyName(name: string, username?: string | null): string {
  const n = name.replace(/\s+/g, ' ').trim();
  const parts = n.split(' ');
  const u = (username ?? '').toLowerCase();
  if (u && parts.length === 2 && parts[0].toLowerCase() === u) {
    const sur = parts[1].toLowerCase();
    for (let k = 3; k <= u.length - 3; k++) {
      const suf = u.slice(k);
      if (sur.startsWith(suf) || suf.startsWith(sur)) return title(`${u.slice(0, k)} ${sur.length >= suf.length ? sur : suf}`);
    }
  }
  return title(n);
}
