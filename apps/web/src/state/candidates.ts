import type { Candidate } from '@rooms/core';

/** A later list merged into the one shown: shown people keep their place, new ones join before "None of these" (kept last). A shown person gains the profiles a later list has for them. Returns `have` when nothing is new. */
export function mergeCandidateList(have: Candidate[], list: Candidate[]): Candidate[] {
  const ids = new Set(have.map((c) => c.id));
  const fresh = list.filter((c) => !ids.has(c.id) && !c.empty);
  const empty = have.filter((c) => c.empty);
  // a shown person whose later copy lists more profiles gains them in place (their card fills in)
  const later = new Map(list.map((c) => [c.id, c]));
  let grew = false;
  const kept = have.map((c) => { const l = later.get(c.id); if (!c.empty && l && l.sources.length > c.sources.length) { grew = true; return { ...c, sources: l.sources }; } return c; });
  if (!fresh.length && !grew && (empty.length || !list.some((c) => c.empty))) return have;
  return [...kept.filter((c) => !c.empty), ...fresh, ...(empty.length ? empty : list.filter((c) => c.empty))];
}
