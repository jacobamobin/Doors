/**
 * A stand-in run to build the fleet view against until the core side streams per-lane tool calls.
 * Only used with `?fleet=mock` in the address; the stage labels it as mock data. Deterministic.
 */

const DOMAINS = ['devpost.com', 'lu.ma', 'github.com', 'linkedin.com', 'x.com', 'medium.com', 'eventbrite.ca', 'utoronto.ca', 'uwaterloo.ca', 'meetup.com', 'dev.to', 'substack.com'];
const SUBJECTS = ['Hack the Valley X', 'HackAI Toronto', 'Waterloo AI meetup', 'Toronto Tech Week', 'StanHQ demo night', 'Hack the North', 'GTA founders dinner', 'CUCAI', 'UofT AI club', 'MLH Fellowship'];
const PEOPLE = ['A. Chen', 'R. Patel', 'M. Okafor', 'J. Silva', 'K. Nguyen', 'S. Haddad', 'L. Moreau', 'T. Kowalski', 'D. Osei', 'P. Ramirez', 'Y. Tanaka', 'N. Ibrahim'];
const ROLES = ['scout', 'profile', 'relationship', 'event', 'company', 'reader', 'verifier'];
// core's goal sentences (packages/core agents.ts goalFor)
const GOALS = [
  (s: string, p: string) => `Find where ${p} works or has worked and where they studied, as stated on public pages about them.`,
  (s: string, p: string) => `Find what is public about ${p}'s work (projects, skills) and who they built things with.`,
  (s: string, p: string) => `Find who organises, judges, speaks at, mentors and sponsors ${s} (https://lu.ma/${s.toLowerCase().replace(/\W+/g, '')}).`,
  (s: string, p: string) => `Read https://devpost.com/software/${p.toLowerCase().replace(/\W+/g, '-')} and save the ties between named people and the jobs or schools it states for them.`,
];

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
}
const pick = <T,>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];

export interface MockRun { start: number; endsAt: number; width: number; events: Record<string, unknown>[] }

/** A 120 s run over `width` lanes starting at `start` (ms epoch), its events sorted by time. */
export function mockRun(start: number, width = 128, perGpu = 64, seconds = 120): MockRun {
  const r = rng(start % 100000 + width);
  const events: Record<string, unknown>[] = [];
  const leads: { at: number; from: number; goal: string }[] = [];
  let seq = 0;
  const end = start + seconds * 1000;
  for (let slot = 1; slot <= width; slot++) {
    let t = start + r() * 2500 + (slot % 16) * 60;
    const gpu = Math.floor((slot - 1) / perGpu);
    const recalledLane = r() < 0.08;
    while (t < end - 2000) {
      const subject = pick(r, SUBJECTS), person = pick(r, PEOPLE);
      // some tasks are leads another lane left on the frontier
      const lead = leads.length && r() < 0.28 ? leads.splice(Math.floor(r() * leads.length), 1)[0] : null;
      const goal = lead && lead.from !== slot && lead.at < t ? lead.goal : pick(r, GOALS)(subject, person);
      const fromSlot = lead && lead.from !== slot && lead.at < t ? lead.from : undefined;
      const role = pick(r, ROLES);
      const base = { agent: `lane-${slot}`, slot, gpu, goal, role, ...(fromSlot ? { fromSlot } : {}) };
      const ev = (at: number, extra: Record<string, unknown>) => events.push({ seq: ++seq, at: new Date(at).toISOString(), status: 'done', message: '', url: null, ...base, ...extra });
      if (recalledLane && r() < 0.7) {
        const host = pick(r, DOMAINS);
        ev(t, { tool: 'recall', status: 'done', recalled: true, url: `https://${host}/${person.toLowerCase().replace(/\W+/g, '')}` });
        ev(t + 200, { tool: 'save_finding', recalled: true, finding: { claim: `${person} was at ${subject}`, quote: `${person} · ${subject} participant`, source: `https://${host}/`, verified: true } });
        ev(t + 300, { tool: 'done', final: true, recalled: true });
        t += 1200 + r() * 2000;
        continue;
      }
      const steps = 3 + Math.floor(r() * 5);
      for (let i = 0; i < steps && t < end - 1500; i++) {
        const kind = i === 0 ? 'search_web' : i === steps - 1 ? 'save_finding' : pick(r, ['fetch_page', 'fetch_page', 'read_stored', 'search_web', 'list_links']);
        const ms = Math.round(300 + r() * (kind === 'fetch_page' ? 1800 : kind === 'read_stored' ? 600 : 900));
        const host = pick(r, DOMAINS);
        const url = `https://${host}/${(kind !== 'search_web' && kind !== 'save_finding') ? (person + ' ' + subject).toLowerCase().replace(/\W+/g, '-') : ''}`;
        const callId = `c${seq + 1}`;
        const q = kind === 'search_web' ? `${i === 0 ? subject : person} ${pick(r, ['organiser', 'judge', 'github', 'linkedin', 'devpost', 'team', 'speaker', '2026'])}` : undefined;
        ev(t, { tool: kind, status: 'running', callId, ...(q ? { query: q } : {}), ...(kind !== 'search_web' && kind !== 'save_finding' ? { url } : {}) });
        const doneAt = t + ms;
        const verified = kind === 'save_finding' && r() < 0.7;
        const finding = kind === 'save_finding'
          ? { claim: `${person} ${pick(r, ['organised', 'judged', 'built a project at', 'spoke at', 'mentored at'])} ${subject}`, quote: `“${person} — ${pick(r, ['organizing team', 'judge', 'winner', 'speaker', 'mentor'])}, ${subject}”`, source: `https://${host}/${subject.toLowerCase().replace(/\W+/g, '-')}`, verified, newPerson: r() < 0.3 }
          : undefined;
        ev(doneAt, { tool: kind, status: 'done', callId, ms, tokens: { in: Math.round(600 + r() * 3400), out: Math.round(40 + r() * 400) }, ...(q ? { query: q } : {}), ...(kind !== 'search_web' && kind !== 'save_finding' ? { url } : {}), ...(finding ? { finding } : {}) });
        if (finding && r() < 0.5) leads.push({ at: doneAt, from: slot, goal: pick(r, GOALS)(pick(r, SUBJECTS), pick(r, PEOPLE)) });
        t = doneAt + 80 + r() * 260;
      }
      ev(t, { tool: 'done', final: true });
      t += 300 + r() * 900;
    }
  }
  events.sort((a, b) => Date.parse(a.at as string) - Date.parse(b.at as string));
  return { start, endsAt: end, width, events };
}

/** The events up to `now`, as a stream would have delivered them. */
export function eventsUntil(run: MockRun, now: number): Record<string, unknown>[] {
  return run.events.slice(0, countUntil(run, now));
}
/** How many events the stream has delivered by `now`. */
export function countUntil(run: MockRun, now: number): number {
  let lo = 0, hi = run.events.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (Date.parse(run.events[m].at as string) <= now) lo = m + 1; else hi = m; }
  return lo;
}
