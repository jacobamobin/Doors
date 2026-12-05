import { strongPathBetween, type PathStep, type PathStrength } from './graph';
import type { Graph, Person } from './types';

const tok = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

/** A person in the graph for a loose name or handle ("ethanchac", "Aathithya"); null when none or several match. */
export function findPersonLoose(g: Graph, phrase: string): Person | null {
  const want = tok(phrase).filter((w) => !['the', 'and', 'with', 'my'].includes(w));
  if (!want.length) return null;
  const hits = Object.values(g.people).filter((p) => {
    const have = new Set([...tok(p.name), ...(p.devpost ? [p.devpost.toLowerCase()] : []), ...(p.github ? [p.github.toLowerCase()] : [])]);
    return want.every((w) => have.has(w) || [...have].some((h) => h.startsWith(w) && w.length >= 4));
  });
  const exact = hits.filter((p) => p.id !== g.meId);
  return exact.length === 1 ? exact[0] : null;
}

export interface Connection { text: string; steps: PathStep[]; strength: PathStrength }

/** The real route between two named people, as a short plain sentence plus its steps (from a to b). */
export function describeConnection(g: Graph, aId: string, bId: string): Connection | null {
  const a = g.people[aId], b = g.people[bId];
  if (!a || !b || aId === bId) return null;
  const found = strongPathBetween(g, aId, bId);
  if (!found || !found.steps.length) return null;
  const { steps, strength } = found;
  const first = (id: string) => g.people[id]?.name ?? 'someone';
  const middle = steps.slice(0, -1).map((s) => first(s.personId));
  const link = steps[0].evidence.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const text = middle.length
    ? `${first(aId)} and ${first(bId)} connect through ${middle.join(' and ')}. First link: ${link}.`
    : `${first(aId)} and ${first(bId)} are directly linked: ${link}.`;
  const weak = strength === 'crowd' ? ' This is the only link I can find and it is weak: they were only in the same large event, not on a team or in a small group.' : '';
  return { text: text + weak, steps, strength };
}
