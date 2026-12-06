import type { Candidate } from '@rooms/core';

/** A later list merged into the one shown: shown people keep their place, new ones join before "None of these" (kept last). Returns `have` when nothing is new. */
export function mergeCandidateList(have: Candidate[], list: Candidate[]): Candidate[] {
  const ids = new Set(have.map((c) => c.id));
  const fresh = list.filter((c) => !ids.has(c.id) && !c.empty);
  const empty = have.filter((c) => c.empty);
  if (!fresh.length && (empty.length || !list.some((c) => c.empty))) return have;
  return [...have.filter((c) => !c.empty), ...fresh, ...(empty.length ? empty : list.filter((c) => c.empty))];
}
