import type { AgentRole } from './agentroles';

/** One unit of agent work: a role pointed at a page, a person or an event, some hops out from the user. */
export interface Task {
  role: AgentRole;
  /** page url, `person:<id>` or `event:<id>` */
  target: string;
  /** 'event': work on the event's people (HackAI attendees and hosts) after the viewer's own rings ran out, not the viewer's own world. */
  ring?: 'event';
  hop: number;
  /** Ties to the user (more first within a hop). */
  ties?: number;
  /** An agent has already read this target for another role (unread targets go first). */
  read?: boolean;
  url?: string;
  /** sources tasks: the person's own profile pages just stored (the agent reads them). */
  urls?: string[];
  personId?: string;
  eventId?: string;
  /** The slot whose finding put this task here (the fleet view draws the hand-off). */
  fromSlot?: number;
}
export const taskKey = (t: Pick<Task, 'role' | 'target'>) => `${t.role}|${t.target}`;

/** Closer hop first, then targets no agent has read yet, then people with the most ties to the user, then arrival order. */
export function before(a: Task & { n: number }, b: Task & { n: number }): boolean {
  if (a.hop !== b.hop) return a.hop < b.hop;
  if (!!a.read !== !!b.read) return !a.read;
  if ((a.ties ?? 0) !== (b.ties ?? 0)) return (a.ties ?? 0) > (b.ties ?? 0);
  return a.n < b.n;
}

/**
 * The swarm's priority list. Every key is taken once per run; `done` holds keys finished by any earlier run (an extractor row
 * exists for that role and target), so each run reads new material.
 */
export class Frontier {
  private q: (Task & { n: number })[] = [];
  private seen = new Set<string>();
  private n = 0;
  constructor(private done: Set<string> = new Set()) {}
  /** false when the key was already queued, taken, or done before. */
  push(t: Task): boolean {
    const k = taskKey(t);
    if (this.seen.has(k) || this.done.has(k)) return false;
    this.seen.add(k);
    const item = { ...t, n: this.n++ };
    let lo = 0, hi = this.q.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (before(this.q[mid], item)) lo = mid + 1; else hi = mid; }
    this.q.splice(lo, 0, item);
    return true;
  }
  pop(): Task | undefined { const t = this.q.shift(); if (!t) return undefined; const { n: _n, ...task } = t; return task; }
  get size() { return this.q.length; }
  markDone(keys: Iterable<string>) { for (const k of keys) this.done.add(k); }
  has(t: Pick<Task, 'role' | 'target'>) { return this.seen.has(taskKey(t)) || this.done.has(taskKey(t)); }
}
