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
