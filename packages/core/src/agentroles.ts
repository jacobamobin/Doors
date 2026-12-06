import { z } from 'zod';

/**
 * The small agents that run on the TELUS GPU, and the checks code applies to everything they say.
 * Parsers keep doing structure; these add what a reader can see on a page. Nothing is stored unless code can tie it to a
 * source page, and every tie or role also needs a verbatim quote that is found in that page and a second "supported" call.
 */
export type AgentRole = 'reader' | 'sources' | 'profile' | 'scout' | 'relationship' | 'company' | 'event' | 'verifier' | 'answer';
export const EXTRACTOR = 'qwen-telus';

export interface StoredPage { url: string; title: string; markdown: string }
/** Page text for a prompt: title, then the markdown, cut to keep calls fast. */
export const pageText = (p: { url?: string; title: string; markdown: string }, max = 12_000) => `${p.title}\n${p.url ?? ''}\n\n${p.markdown}`.slice(0, max);

// ---------------------------------------------------------------- reader (one per project page)
export const readerSchema = z.object({
  what: z.string().nullable().optional(),
  tech: z.array(z.string()).max(20),
  tags: z.array(z.string()).max(10),
  prizes: z.array(z.string()).max(10),
  links: z.array(z.object({ kind: z.enum(['repo', 'demo', 'video', 'other']), url: z.string() })).max(10),
});
export const READER_PROMPT = 'You read one hackathon project page. Give what the project does in one plain line (no hype), the technologies it was built with, up to 10 short topic tags, any prizes it won as stated, and its outbound links (code repository, live demo, video). Only what the page states.';

// ---------------------------------------------------------------- profile (one per person, their stored pages only)
export const profileSchema = z.object({
  tags: z.array(z.object({ tag: z.string(), source: z.string() })).max(15),
  knownFor: z.object({ text: z.string(), sources: z.array(z.string()) }).nullable(),
  sameAs: z.array(z.string()).max(5),
});
export const PROFILE_PROMPT = 'You read the public pages below about one person; each page starts with its id in brackets like [S1]. Give up to 15 skill or interest tags, each with the id of the page that shows it, and one short line saying what they are known for, citing the page ids it rests on. In sameAs list any other profile URLs of theirs that these pages link to. Never use outside knowledge; anything you cannot cite is left out.';

// ---------------------------------------------------------------- scout (one per person)
export const scoutSchema = z.object({ pick: z.array(z.object({ url: z.string(), why: z.string() })).max(3) });
export const SCOUT_PROMPT = 'Below are links found on one person\'s public pages. Pick at most 3 that are worth reading to learn about this person\'s own work: their personal site, their public GitHub profile or a public portfolio. Skip social networks, anything that needs a login, shops, and pages about other people.';

// ---------------------------------------------------------------- relationship (one per page)
export const TIE_TYPES = ['built_together', 'same_team', 'mentor_of', 'judge_of', 'co_organised', 'co_founder', 'colleague_at', 'classmate_at'] as const;
export type TieType = (typeof TIE_TYPES)[number];
export const relationshipSchema = z.object({
  ties: z.array(z.object({
    a: z.string(), aUrl: z.string().nullable().optional(), b: z.string(), bUrl: z.string().nullable().optional(),
    type: z.enum(TIE_TYPES), org: z.string().nullable().optional(), quote: z.string(),
  })).max(20),
});
export const RELATIONSHIP_PROMPT = 'Find ties between two named people that this page states outright: built a project together, were on the same team, one mentored or judged the other, organised something together, co-founded something, worked at the same organisation, or studied at the same school. For each give both names, each person\'s own profile link if the page has one, the type, the organisation when there is one, and a short verbatim quote from the page that states the tie. Two people merely attending the same event is not a tie. If there are none, return an empty list.';

// ---------------------------------------------------------------- company / role (per person and per page)
export const companySchema = z.object({
  roles: z.array(z.object({
    person: z.string().nullable().optional(), personUrl: z.string().nullable().optional(),
    employer: z.string().nullable().optional(), title: z.string().nullable().optional(), school: z.string().nullable().optional(), dates: z.string().nullable().optional(), quote: z.string(),
  })).max(15),
});
export const COMPANY_PROMPT = 'Find where people work or study as stated on this page: employer, job title, school, and dates when given. For each give the person\'s name (null when the page is about one person), their own profile link if shown, and a short verbatim quote from the page that states it. Only roles the page states; nothing guessed from logos or sponsors.';

// ---------------------------------------------------------------- event (per event page)
export const eventSchema = z.object({
  people: z.array(z.object({ name: z.string(), profileUrl: z.string().nullable().optional(), role: z.enum(['organiser', 'speaker', 'judge', 'mentor']), title: z.string().nullable().optional(), quote: z.string() })).max(40),
  sponsors: z.array(z.object({ name: z.string(), quote: z.string() })).max(30),
  tags: z.array(z.string()).max(10),
});
export const EVENT_PROMPT = 'You read one event page. List the organisers, speakers, judges and mentors it names (with their own profile link if shown and their stated title), the sponsor companies it names, and up to 10 topic tags. Each person and sponsor needs a short verbatim quote from the page.';

// ---------------------------------------------------------------- verifier and answer
export const verifierSchema = z.object({ supported: z.boolean() });
export const VERIFIER_PROMPT = 'You check one claim against one quote. Answer supported only if the quote plainly states the claim and names (or unmistakably refers to) every person and organisation in it. A context line may say whose own profile page or which event page the quote is from: there, a first-person or unnamed statement ("I", "my", a bio line, "Hosted by") refers to that person or that event. Everything else in the claim must still be stated by the quote. Anything weaker, implied, generic or about different people is not supported; a prize or an item named on a page does not make a company a sponsor.';
export const answerSchema = z.object({ found: z.boolean(), answer: z.string().nullable(), quote: z.string().nullable() });
export const ANSWER_PROMPT = 'Answer the question from this one page only. If the page does not answer it, found is false. When found, give a one-sentence answer and a short verbatim quote from the page that supports it.';

// ---------------------------------------------------------------- checks in code

/**
 * Text as a reader sees it: markdown links and images become their text, autolinks, HTML tags, escapes, entities and emphasis marks go,
 * quotes and dashes are evened out, whitespace collapses. A model quoting "Engineer at Apple" from "Engineer at [Apple](https://apple.com)"
 * quotes the page verbatim; only the markup differs.
 */
export const norm = (s: string) => s.normalize('NFKC')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<https?:[^>\s]*>/g, ' ').replace(/<\/?[a-z][^>]*>/gi, ' ')
  .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—―]/g, '-').replace(/…/g, '...')
  .replace(/^[ \t]*(#{1,6}|>+)[ \t]/gm, ' ').replace(/[*_|\[\]()~]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
/** A quote counts only when it really is on the page: at least `min` characters (12), found verbatim after markup and whitespace are evened out. */
export function quoteInPage(quote: string | null | undefined, pageText: string, min = 12): boolean {
  if (!quote) return false;
  const q = norm(quote);
  if (q.length < min) return false;
  const p = norm(pageText);
  if (q.length >= 12) return p.includes(q);
  // A short quote (a skill tag) must stand as its own word.
  return new RegExp(`(^|[^\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(p);
}

/** A person is named in a quote when one of their name words (3+ letters) appears in it: a tie or role quote must name who it is about. */
export function namedIn(name: string | null | undefined, quote: string): boolean {
  if (!name) return false;
  const q = norm(quote);
  return norm(name).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3).some((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(q));
}

/** Profile output with every uncited claim dropped: a tag or "known for" line must cite one of the given page ids. */
export function keepCited(out: z.infer<typeof profileSchema>, ids: Set<string>) {
  const ok = (s: string) => ids.has(s.trim().replace(/^\[|\]$/g, ''));
  const tags = out.tags.filter((t) => ok(t.source)).map((t) => ({ tag: t.tag.trim().toLowerCase().slice(0, 40), source: t.source.trim().replace(/^\[|\]$/g, '') }));
  const srcs = (out.knownFor?.sources ?? []).map((s) => s.trim().replace(/^\[|\]$/g, '')).filter((s) => ids.has(s));
  return { tags: [...new Map(tags.map((t) => [t.tag, t])).values()], knownFor: out.knownFor && srcs.length ? { text: out.knownFor.text.slice(0, 200), sources: srcs } : null };
}

const BLOCKED = /(^|\.)(instagram\.com|facebook\.com|fb\.com|linkedin\.com|x\.com|twitter\.com|tiktok\.com|threads\.net|snapchat\.com|discord\.(gg|com)|t\.me|wa\.me|accounts\.google\.com|docs\.google\.com|drive\.google\.com|notion\.so|medium\.com|youtube\.com|youtu\.be|devpost\.com|luma\.com|lu\.ma|calendly\.com|mailto)$/i;
/** Links a scout may choose from: public http(s) pages, no social networks, login walls or cookie-gated hosts, no hosts the parsers already read. */
export function scoutable(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (BLOCKED.test(u.hostname.replace(/^www\./, ''))) return false;
  if (/login|signin|sign-in|signup|auth|oauth|checkout|cart/i.test(u.pathname)) return false;
  if (/\.(pdf|zip|png|jpe?g|gif|mp4|mov)$/i.test(u.pathname)) return false;
  return true;
}
/** Markdown links on a page: [text](https://...). */
export const linksIn = (markdown: string) => [...new Set([...markdown.matchAll(/\]\((https?:\/\/[^\s)]+)\)/g)].map((m) => m[1]))];

/** Profile handles a URL names (Devpost or GitHub user pages only). */
export function handleOf(url: string | null | undefined): { devpost?: string; github?: string } | null {
  if (!url) return null;
  const dp = url.match(/^https?:\/\/(?:www\.)?devpost\.com\/([A-Za-z0-9_-]{1,40})\/?$/i);
  if (dp && !['software', 'hackathons', 'settings', 'users', 'search'].includes(dp[1].toLowerCase())) return { devpost: dp[1] };
  const gh = url.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/?$/i);
  if (gh && !['orgs', 'topics', 'features', 'about', 'login', 'settings'].includes(gh[1].toLowerCase())) return { github: gh[1] };
  return null;
}

/**
 * Identity stays rule-based. A model may propose that profile B is the same person as A; the link is kept only when A's own
 * stored page links to B (an explicit link) and B names a Devpost or GitHub handle. Never on a name.
 */
export function explicitSameAs(proposed: string, ownPageLinks: string[]): { devpost?: string; github?: string } | null {
  const h = handleOf(proposed);
  if (!h) return null;
  const k = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  return ownPageLinks.some((l) => k(l) === k(proposed)) ? h : null;
}

const TIE_LABEL: Record<TieType, string> = {
  built_together: 'Built together', same_team: 'Same team', mentor_of: 'Mentor', judge_of: 'Judge', co_organised: 'Organised together',
  co_founder: 'Co-founders', colleague_at: 'Colleagues', classmate_at: 'Classmates',
};
/** Ties that count as knowing each other (stored as teammate edges). Mentoring and judging stay as facts only. */
export const TIE_IS_KNOWN: Record<TieType, boolean> = { built_together: true, same_team: true, co_founder: true, colleague_at: true, classmate_at: true, co_organised: true, mentor_of: false, judge_of: false };
/** A quote as shown to people: markdown links reduced to their text, whitespace collapsed, cut at 200 characters. */
export const cleanQuote = (q: string) => q.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[-*#>\s]+/gm, '').replace(/\s+/g, ' ').trim().slice(0, 200);
/** The edge evidence line for a verified tie: what it is, then the quote, so the UI can show it as read by an agent. */
export const tieEvidence = (type: TieType, org: string | null, quote: string) => `${TIE_LABEL[type]}${org ? ` at ${org.slice(0, 60)}` : ''} (read by an agent): "${cleanQuote(quote)}"`;
export const tieClaim = (a: string, b: string, type: TieType, org: string | null) => `${a} and ${b}: ${TIE_LABEL[type].toLowerCase()}${org ? ` at ${org}` : ''}`;

// ---------------------------------------------------------------- structured agent events (no schema change)
/**
 * GPU agents' agent_events lines carry a compact JSON tail after this separator: the message column stays a readable line and
 * readers (agentEventsAfter) split it into { message, data }. Fields: phase start|end|final, callId, slot, role, tool, query, url, domain,
 * ms, ok, tokens {in,out}, fromSlot, runId, finding {claim, quote, source, verified, newPerson}, final, recalled.
 */
export const EVENT_DATA_SEP = '\u241E';
export function splitEventMessage(m: string): { message: string; data: Record<string, unknown> | null } {
  const i = m.indexOf(EVENT_DATA_SEP);
  if (i < 0) return { message: m, data: null };
  try { return { message: m.slice(0, i), data: JSON.parse(m.slice(i + 1)) as Record<string, unknown> }; } catch { return { message: m.slice(0, i), data: null }; }
}
