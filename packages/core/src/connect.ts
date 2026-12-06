import { knowsWhy, strongPathBetween, type PathStep, type PathStrength } from './graph';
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
  if (exact.length <= 1) return exact[0] ?? null;
  // Several people match ("Ethan"): prefer the asker's teammates, then people they know, and take it only when one is clearly first.
  const knownWhy = knowsWhy(g);
  const mates = new Set<string>();
  for (const e of g.edges) if (e.kind === 'teammate' && (e.src.id === g.meId || e.dst.id === g.meId)) mates.add(e.src.id === g.meId ? e.dst.id : e.src.id);
  const score = (p: Person) => (mates.has(p.id) ? 2 : knownWhy.has(p.id) ? 1 : 0);
  const best = Math.max(...exact.map(score));
  const top = exact.filter((p) => score(p) === best);
  return best > 0 && top.length === 1 ? top[0] : null;
}

export interface Connection { text: string; steps: PathStep[]; strength: PathStrength }

/** The real route between two named people, as a short plain sentence plus its steps (from a to b). */
/**
 * The best route from the owner to a person (teammate chains first, then close ties, then a shared big event): the one route the home
 * card's intro door names, "How do I know X?" and "How do I get introduced to X?" all give.
 */
export function bestRoute(g: Graph, toId: string): { steps: PathStep[]; strength: PathStrength } | null {
  if (!g.meId || toId === g.meId || !g.people[toId]) return null;
  const r = strongPathBetween(g, g.meId, toId);
  return r && r.steps.length ? r : null;
}

export function describeConnection(g: Graph, aId: string, bId: string): Connection | null {
  const a = g.people[aId], b = g.people[bId];
  if (!a || !b || aId === bId) return null;
  // Prefer a route that does not run through the asker, unless that route is weaker than the one through them.
  const rank = { teammates: 0, close: 1, crowd: 2 } as const;
  const direct = strongPathBetween(g, aId, bId);
  const around = g.meId !== aId && g.meId !== bId ? strongPathBetween(g, aId, bId, 3, g.meId) : null;
  const found = around && direct && rank[around.strength] <= rank[direct.strength] ? around : direct;
  if (!found || !found.steps.length) return null;
  const { steps, strength } = found;
  const first = (id: string) => g.people[id]?.name ?? 'someone';
  const middle = steps.slice(0, -1).map((s) => (s.personId === g.meId ? 'you' : first(s.personId)));
  const link = steps[0].evidence.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const title = (t: string) => t.match(/"([^"]+)"/)?.[1] ?? null;
  const t1 = title(steps[0].evidence), t2 = steps.length === 2 ? title(steps[1].evidence) : null;
  const viaMe = steps.length === 2 && steps[0].personId === g.meId && t1 && t2;
  const text = viaMe
    ? `${first(aId)} and ${first(bId)} both built with you: ${t1} with ${first(aId).split(' ')[0]}, ${t2} with ${first(bId).split(' ')[0]}.`
    : middle.length
    ? `${first(aId)} and ${first(bId)} connect through ${middle.join(' and ')}. First link: ${link}.`
    : `${first(aId)} and ${first(bId)} are directly linked: ${link}.`;
  const weak = strength === 'crowd' ? ' This is the only link I can find and it is weak: they were only in the same large event, not on a team or in a small group.' : '';
  return { text: text + weak, steps, strength };
}
