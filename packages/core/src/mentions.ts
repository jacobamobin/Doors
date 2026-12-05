/**
 * The people a chat answer mentions by name, so the UI can link every name to its person (no model, no guessing): a name links only when it
 * belongs to exactly one person among those the answer's blocks reference by id, or, failing that, exactly one person in the graph.
 * A first name links only when exactly one referenced person has it. Same-name people the answer does not reference are never linked.
 */
export interface PersonMention { name: string; id: string; kind: 'person' }

const SKIP_KEY = /(^id$|Id$|^ids$|url|Url|^kind$|^type$|photo|Photo|^at$|At$|^ref$)/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function walk(v: unknown, texts: string[], refs: Map<string, string>, key = '') {
  if (typeof v === 'string') { if (!SKIP_KEY.test(key) && /\p{L}/u.test(v)) texts.push(v); return; }
  if (Array.isArray(v)) { for (const x of v) walk(x, texts, refs, key); return; }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    // A person the block references by id, with the name it shows: {personId, name} or {kind: 'person', id, name}.
    const id = typeof o.personId === 'string' ? o.personId : o.kind === 'person' && typeof o.id === 'string' ? o.id : null;
    const name = typeof o.name === 'string' ? o.name : o.person && typeof (o.person as { name?: unknown }).name === 'string' ? (o.person as { name: string }).name : null;
    if (id && name) refs.set(id, name);
    for (const [k, x] of Object.entries(o)) walk(x, texts, refs, k);
  }
}

/** Mentions in an answer's blocks and follow-ups. `people` = every person the caller knows by id (the session graph, plus pass people). */
export function mentionsOf(answer: { blocks?: unknown; followUps?: unknown } | null | undefined, people: Record<string, { name: string }>): { mentions: PersonMention[]; people: Record<string, string> } {
  const texts: string[] = [], refs = new Map<string, string>();
  walk(answer?.blocks, texts, refs);
  walk(answer?.followUps, texts, refs);
  const all = texts.join('\n');
  const byName = new Map<string, Set<string>>();
  const add = (name: string, id: string) => { const k = name.trim(); if (k.length >= 3) byName.set(k, (byName.get(k) ?? new Set()).add(id)); };
  for (const [id, p] of Object.entries(people)) if (p?.name) add(p.name, id);
  for (const [id, name] of refs) add(name, id);
  const out = new Map<string, string>();
  for (const [name, ids] of byName) {
    if (!new RegExp(`(^|[^\\p{L}])${esc(name)}($|[^\\p{L}])`, 'u').test(all)) continue;
    const referenced = [...ids].filter((i) => refs.has(i));
    const id = referenced.length === 1 ? referenced[0] : referenced.length === 0 && ids.size === 1 ? [...ids][0] : null;
    if (id) out.set(name, id);
  }
  // First names, only for people the answer references, and only when no other referenced person shares it.
  const firsts = new Map<string, Set<string>>();
  for (const [id, name] of refs) { const f = name.trim().split(/\s+/)[0]; if (f && f.length >= 3 && f !== name.trim()) firsts.set(f, (firsts.get(f) ?? new Set()).add(id)); }
  // Search for first names only where they stand alone, not inside a full name already linked.
  let rest = all;
  for (const name of [...out.keys()].sort((x, y) => y.length - x.length)) rest = rest.split(name).join(' ');
  for (const [f, ids] of firsts) {
    if (ids.size !== 1 || out.has(f) || byName.has(f)) continue;
    if (new RegExp(`(^|[^\\p{L}])${esc(f)}($|[^\\p{L}])`, 'u').test(rest)) out.set(f, [...ids][0]);
  }
  const mentions = [...out].map(([name, id]) => ({ name, id, kind: 'person' as const })).sort((a, b) => b.name.length - a.name.length);
  return { mentions, people: Object.fromEntries(out) };
}
