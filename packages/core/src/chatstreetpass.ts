// StreetPass questions in chat, answered in code: "Who did I meet today / at <event> / this week?", "Who did I cross paths with?",
// and "Draft a follow-up to <name>". These are the only answers that see sample (demo) passes; everywhere else only real passes count.
import { torontoDate } from './cityq';
import { callName, pickChannel, type CompanyTier } from './draft';
import { passWeekday, passDay, minutesLabel, passIsTie } from './passrule';
import { ownerOf, streetPassEnabled, withAllPasses, type PassOut } from './streetpass';
import type { Answer, Block, Step } from './blocks';
import type { Graph } from './types';

export const STREETPASS_RE = /\bwho (?:did|have) i (?:meet|met|see|seen|run into|bump(?:ed)? into|cross(?:ed)? paths with)\b|\b(?:who|people) i (?:met|crossed paths with)\b|\bcross(?:ed)? paths with\b|\bstreet ?pass\b|\bmy passes\b/i;
export const FOLLOWUP_RE = /\b(?:draft|write)\s+(?:me\s+)?(?:a\s+)?follow[- ]?up\s+(?:message\s+)?(?:to|for|with)\s+(.+?)\s*[?.!]*$/i;

const first = (name: string) => name.split(' ')[0];
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "today", "yesterday", "on Friday" (within the week) or "on Fri Dec 4", in Toronto time. */
export function whenLabel(iso: string, now = Date.now()): string {
  const day = torontoDate(iso), today = torontoDate(new Date(now).toISOString()), yday = torontoDate(new Date(now - 86400_000).toISOString());
  if (day === today) return 'today';
  if (day === yday) return 'yesterday';
  return now - Date.parse(iso) < 6 * 86400_000 ? `on ${passWeekday(iso)}` : `on ${passDay(iso)}`;
}

/**
 * The draft tier for a follow-up, reusing draft.ts tiers: a pass you talked at is an 'acquaintance' (a real shared moment, kept light);
 * a brief pass is 'outside' (no claimed relationship: it may say you were both there, never that you met).
 */
export const passTier = (p: Pick<PassOut, 'minutes' | 'count'>): CompanyTier => (passIsTie(p) ? 'acquaintance' : 'outside');

/** The short follow-up for one pass. It names only the real encounter, and says "meet" only for a conversation-length pass. */
export function followUpText(p: Pick<PassOut, 'eventName' | 'placeName' | 'firstAt' | 'minutes' | 'count' | 'strength'>, toFirst: string, now = Date.now()): string {
  const where = p.eventName ?? p.placeName ?? 'the event';
  const when = whenLabel(p.firstAt, now);
  if (passTier(p) === 'outside') return `Hi ${toFirst}, I think we crossed paths at ${where} ${when}. Would be good to say a proper hello. Want to connect?`;
  if (p.strength === 'hung out') return `Hi ${toFirst}, it was great hanging out at ${where} ${when}. Want to stay in touch?`;
  return `Hi ${toFirst}, good to meet you at ${where} ${when}. Want to stay in touch?`;
}

function scopeOf(text: string, passes: PassOut[], now = Date.now()): { label: string; keep: (p: PassOut) => boolean } {
  const today = torontoDate(new Date(now).toISOString());
  if (/\btoday\b|\btonight\b/i.test(text)) return { label: 'today', keep: (p) => torontoDate(p.lastAt) === today || torontoDate(p.firstAt) === today };
  if (/\byesterday\b/i.test(text)) { const y = torontoDate(new Date(now - 86400_000).toISOString()); return { label: 'yesterday', keep: (p) => torontoDate(p.firstAt) === y }; }
  if (/\b(?:this|past|last) week\b|\blast 7 days\b/i.test(text)) return { label: 'this week', keep: (p) => now - Date.parse(p.lastAt) <= 7 * 86400_000 };
  const at = /\b(?:at|during)\s+(.+?)\s*[?.!]*$/i.exec(text);
  if (at) {
    const words = at[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'a', 'an', 'event', 'hackathon'].includes(w));
    const hit = (n: string | null) => !!n && words.length > 0 && words.every((w) => n.toLowerCase().includes(w));
    const ev = passes.find((p) => hit(p.eventName) || hit(p.placeName));
    if (ev) return { label: `at ${ev.eventName ?? ev.placeName}`, keep: (p) => hit(p.eventName) || hit(p.placeName) };
    return { label: `at ${at[1]}`, keep: () => false };
  }
  return { label: '', keep: () => true };
}

export async function streetPassAnswer(g0: Graph, text: string, step: (s: Step) => void, now = Date.now(), demo = false, sessionId = ''): Promise<Answer | null> {
  const fu = FOLLOWUP_RE.exec(text);
  if (!fu && !STREETPASS_RE.test(text)) return null;
  if (!g0.meId) return null;
  // Real passes first; sample passes only in demo mode (?demo=1) when there are no real ones.
  const { passes } = await withAllPasses(g0, sessionId, demo);
  const owner = sessionId ? await ownerOf(sessionId) : null;
  const on = owner ? await streetPassEnabled(owner.visitor) : false;

  if (fu) {
    const words = fu[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
    const mine = passes.filter((p) => words.length && words.every((w) => p.name.toLowerCase().includes(w)));
    // A follow-up to someone you have no pass with is not a StreetPass question: let the usual draft handle it.
    if (!mine.length) return null;
    const best = [...mine].sort((a, b) => Number(passIsTie(b)) - Number(passIsTie(a)) || Date.parse(b.lastAt) - Date.parse(a.lastAt))[0];
    step({ tool: 'streetpass', label: `Reading your pass with ${first(best.name)}`, nodes: [{ kind: 'person', id: best.personId }] });
    const person = g0.people[best.personId];
    const to = person ? callName(person) ?? first(best.name) : first(best.name);
    const channel = person ? pickChannel(person, 'in') : 'imessage';
    const where = best.eventName ?? best.placeName ?? 'the event';
    return {
      blocks: [
        { type: 'text', text: `A short follow-up to ${to}, based only on your pass at ${where} ${whenLabel(best.firstAt, now)}${best.demo ? ' (sample data, so check it before sending)' : ''}.` },
        { type: 'passes', title: 'Your pass', passes: [best], followUp: { toId: best.personId, tier: passTier(best), channel, subject: channel === 'gmail' ? `From ${where}` : null, body: followUpText(best, to, now) } },
      ],
      followUps: ['Who did I meet today?', 'Who did I cross paths with this week?'],
    };
  }

  step({ tool: 'streetpass', label: 'Looking through your StreetPass passes', nodes: [] });
  const scope = scopeOf(text, passes, now);
  const scoped = passes.filter(scope.keep);
  // one row per person (their strongest pass, then the latest): the lead, the stats strip and the card all count these same rows
  const shown = onePerPerson(scoped);
  if (!shown.length) {
    const lead = !on && !passes.length
      ? 'StreetPass is off, so there are no passes yet. It needs an account and the Doors phone app; it remembers who you cross paths with at events (only people who also have it on).'
      : `No StreetPass passes ${scope.label || 'yet'}.`;
    // a narrower window with nothing in it still points at the passes there are
    const all = onePerPerson(passes);
    const more = scope.label && all.length ? ` You crossed paths with ${all.length} ${all.length === 1 ? 'person' : 'people'} before that.` : '';
    return { blocks: [{ type: 'text', text: lead + more }], followUps: scope.label ? ['Who did I cross paths with?'] : ["What's coming up?"] };
  }
  const people = new Set(shown.map((p) => p.personId));
  const strong = new Map<string, PassOut['strength']>();
  const rank = { brief: 0, talked: 1, 'hung out': 2 } as const;
  for (const p of shown) { const c = strong.get(p.personId); if (!c || rank[p.strength] > rank[c]) strong.set(p.personId, p.strength); }
  const n = (s: PassOut['strength']) => [...strong.values()].filter((x) => x === s).length;
  const parts = [n('hung out') ? `${n('hung out')} hung out` : '', n('talked') ? `${n('talked')} talked` : '', n('brief') ? `${n('brief')} brief` : ''].filter(Boolean);
  const events = [...new Set(scoped.map((p) => p.eventName ?? p.placeName).filter(Boolean))] as string[];
  const where = events.length === 1 && !scope.label.startsWith('at ') ? ` at ${events[0]}` : events.length > 1 ? ` at ${plural(events.length, 'event')}` : '';
  const sample = shown.every((p) => p.demo) ? ' These are sample passes for the demo.' : shown.some((p) => p.demo) ? ' Passes marked sample are demo data.' : '';
  const lead = `${scope.label ? scope.label.charAt(0).toUpperCase() + scope.label.slice(1) + ' you' : 'You'} crossed paths with ${plural(people.size, 'person', 'people')}${where}: ${parts.join(', ')}.${sample}`;
  const pick = shown.find((p) => passIsTie(p)) ?? shown[0];
  const blocks: Block[] = [
    { type: 'text', text: lead },
    { type: 'passes', title: `StreetPass${scope.label ? ` ${scope.label}` : ''}`, passes: shown.slice(0, 24) },
  ];
  return { blocks, followUps: [`Draft a follow-up to ${pick.name}`, scope.label === 'today' ? 'Who did I cross paths with this week?' : 'Who did I meet today?'] };
}

const RANK = { brief: 0, talked: 1, 'hung out': 2 } as const;
/** Each person once (by id, and by name for duplicate person rows): their strongest pass, then the most recent. Order kept by recency. */
export function onePerPerson(passes: PassOut[]): PassOut[] {
  const best = new Map<string, PassOut>();
  const key = (p: PassOut) => p.name.trim().toLowerCase() || p.personId;
  const byId = new Map<string, string>();
  for (const p of passes) {
    const k = byId.get(p.personId) ?? key(p);
    byId.set(p.personId, k);
    const cur = best.get(k);
    if (!cur || RANK[p.strength] > RANK[cur.strength] || (RANK[p.strength] === RANK[cur.strength] && Date.parse(p.lastAt) > Date.parse(cur.lastAt))) best.set(k, p);
  }
  const keep = new Set(best.values());
  return passes.filter((p) => keep.has(p));
}

/** One row's detail line: "HackAI Toronto @ StanHQ · Fri Dec 4, 8:05 p.m. · about 7 min". */
export function passLine(p: PassOut): string {
  const t = new Date(p.firstAt);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' }).format(t);
  return `${p.eventName ?? p.placeName ?? 'Nearby'} · ${passDay(p.firstAt)}, ${time} · ${minutesLabel(p.minutes)}${p.count > 1 ? `, ${p.count} times` : ''}`;
}
