// Ties from a person's public LinkedIn posts (Bright Data posts dataset, discovered from the profile URL in their person_links).
// A tie is written only when a post both TAGS someone (a link to their LinkedIn profile) and NAMES them in its text:
//   - in a post the person wrote: each tagged person the text names;
//   - in someone else's post that tags and names the person: the author, plus co-tagged people named in the same sentence as the person.
// Reposts, reactions and posts that do not tag the person give nothing; "people also viewed" and recommendations are never read.
// Matching is by LinkedIn profile (person_links, then people.linkedin), then by exact name among people already tied to this person; otherwise
// the person is created from the tag (name, profile link), source = the post.
import { sql } from './sql';
import { addEdge, forgetGraphs, upsertPerson } from './db';
import { brightConfigured, brightRows } from './brightdata';

export const LINKEDIN_POSTS_DATASET = 'gd_lyy3tktm25m4avu764';
export interface LinkedinTie { slug: string; name: string; url: string; postUrl: string; postedAt: string | null; evidence: string; role: 'named by them' | 'named them' | 'named together' }
export interface LinkedinTiesResult { url: string; posts: number; own: number; ties: number; created: number; matched: number; people: string[]; skipped: string | null; examples: { personId: string; name: string; evidence: string }[] }

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === 'string' ? v : '');
/** The profile slug of a LinkedIn /in/ URL (any country subdomain, any tracking query), lowercased. */
export const linkedinSlug = (u: string): string | null => { const m = /linkedin\.com\/in\/([^/?#]+)/i.exec(u); return m ? decodeURIComponent(m[1]).toLowerCase() : null; };
const named = (text: string, name: string) => name.trim().length > 2 && text.toLowerCase().includes(name.trim().toLowerCase());
const sentences = (t: string) => t.split(/(?<=[.!?])\s+|\n+/);
/** The sentence of the post that names them (at most 220 characters around the name), so the evidence is what the post says about them. */
const snippet = (t: string, name: string) => {
  const sent = (sentences(t).find((x) => named(x, name)) ?? t).replace(/\s+/g, ' ').replace(/\s+([,.!?'])/g, '$1').trim();
  if (sent.length <= 220) return sent;
  const i = Math.max(0, sent.toLowerCase().indexOf(name.toLowerCase().replace(/\s+([,.!?'])/g, '$1')) - 100);
  return `${i ? '…' : ''}${sent.slice(i, i + 220).trim()}…`;
};
const month = (d: string | null) => (d ? new Date(d).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');

/**
 * Pure: ties in the posts discovered from one profile. `self` is the profile's slug and name. A row whose author name is the person's and
 * whose author slug differs (a renamed vanity URL) is still theirs, because these rows come from that profile's own activity.
 */
export function linkedinPostTies(rows: Row[], self: { slug: string; name: string }): { ties: LinkedinTie[]; own: number } {
  const selfSlugs = new Set([self.slug.toLowerCase()]);
  for (const r of rows) if (s(r.user_name).trim().toLowerCase() === self.name.trim().toLowerCase() && s(r.user_id)) selfSlugs.add(s(r.user_id).toLowerCase());
  const out = new Map<string, LinkedinTie>();
  const put = (t: LinkedinTie) => { if (!selfSlugs.has(t.slug) && !out.has(t.slug)) out.set(t.slug, t); };
  let own = 0;
  for (const r of rows) {
    if (r.error || r.error_code) continue;
    const text = s(r.post_text);
    const postUrl = s(r.url);
    const at = s(r.date_posted) || null;
    const tags = (Array.isArray(r.tagged_people) ? r.tagged_people : []).map((t: Row) => ({ name: s(t?.name).trim(), slug: linkedinSlug(s(t?.link)) })).filter((t): t is { name: string; slug: string } => !!t.slug && !!t.name);
    const author = s(r.user_id).toLowerCase();
    if (selfSlugs.has(author)) {
      own++;
      for (const t of tags) if (named(text, t.name)) put({ slug: t.slug, name: t.name, url: `https://www.linkedin.com/in/${t.slug}/`, postUrl, postedAt: at, role: 'named them',
        evidence: `${self.name} named ${t.name} in a LinkedIn post (${month(at)}): "${snippet(text, t.name)}"` });
      continue;
    }
    // Someone else's post: it must tag and name the person.
    const me = tags.find((t) => selfSlugs.has(t.slug));
    if (!me || !named(text, me.name) || !author) continue;
    const authorName = s(r.user_name).replace(/\s*🔜.*$/u, '').trim();
    if (authorName) put({ slug: author, name: authorName, url: `https://www.linkedin.com/in/${author}/`, postUrl, postedAt: at, role: 'named by them',
      evidence: `${authorName} named ${self.name} in a LinkedIn post (${month(at)}): "${snippet(text, me.name)}"` });
    const withMe = sentences(text).filter((x) => named(x, me.name));
    for (const t of tags) if (!selfSlugs.has(t.slug) && withMe.some((x) => named(x, t.name))) put({ slug: t.slug, name: t.name, url: `https://www.linkedin.com/in/${t.slug}/`, postUrl, postedAt: at, role: 'named together',
      evidence: `${authorName || 'A LinkedIn post'} named ${t.name} and ${self.name} together (${month(at)}): "${snippet(withMe.find((x) => named(x, t.name))!, t.name)}"` });
  }
  return { ties: [...out.values()], own };
}

/** Reads the person's recent LinkedIn posts (one Bright Data request, at most `limit` post records) and writes the ties (see the header). */
export async function linkedinTies(personId: string, o: { limit?: number; fresh?: boolean; rows?: Row[] } = {}): Promise<LinkedinTiesResult | null> {
  const db = sql();
  const [p] = await db`select p.id, p.name, l.url from people p join person_links l on l.person_id = p.id and l.platform = 'linkedin'
    where p.id = ${personId} and not p.hidden and l.url ~* 'linkedin\\.com/in/' order by l.url limit 1`;
  if (!p) return null;
  const url = String(p.url), slug = linkedinSlug(url);
  if (!slug) return null;
  const res: LinkedinTiesResult = { url, posts: 0, own: 0, ties: 0, created: 0, matched: 0, people: [], skipped: null, examples: [] };
  let rows = o.rows;
  if (!rows) {
    if (!brightConfigured()) { res.skipped = 'Bright Data not configured'; return res; }
    // Once a week per profile: the ties are already written.
    if (!o.fresh) {
      const [done] = await db`select 1 from brightdata_ledger where platform = 'linkedin_posts' and url = ${url} and status = 'ok' and at > now() - interval '7 days' limit 1`.catch(() => []);
      if (done) { res.skipped = 'read this week'; return res; }
    }
    const limit = Math.max(1, Math.min(20, o.limit ?? Number(process.env.LINKEDIN_POSTS_LIMIT ?? 10)));
    const r = await brightRows(`${LINKEDIN_POSTS_DATASET}&type=discover_new&discover_by=profile_url&limit_per_input=${limit}`, [{ url }], { timeoutMs: 240_000 });
    await db`insert into brightdata_ledger (platform, url, status, person_id, process) values ('linkedin_posts', ${url}, ${'rows' in r ? 'ok' : 'failed'}, ${personId}, 'ties')`.catch(() => null);
    if (!('rows' in r)) { res.skipped = r.reason; return res; }
    rows = r.rows;
  }
  res.posts = rows.length;
  const { ties, own } = linkedinPostTies(rows, { slug, name: String(p.name) });
  res.own = own;
  if (!ties.length) return res;
  const held = new Map<string, string>();
  for (const r of await db`select person_id, url from person_links where platform = 'linkedin'`) {
    const k = linkedinSlug(String(r.url));
    if (k && ties.some((t) => t.slug === k) && !held.has(k)) held.set(k, String(r.person_id));
  }
  // Then people.linkedin (a profile slug the person's own Devpost or GitHub gave), then someone already tied to this person with exactly the
  // tagged name (the teammate a post names: "With the help of Aathithya Ananth, we built Bin Buddy"). Only then is a new person created.
  const missing = ties.filter((t) => !held.has(t.slug));
  if (missing.length) {
    for (const r of await db`select id, linkedin from people where not hidden and linkedin is not null and lower(linkedin) = any(${missing.map((t) => t.slug)}::text[])`) {
      const k = linkedinSlug(`linkedin.com/in/${String(r.linkedin)}`) ?? String(r.linkedin).toLowerCase();
      if (!held.has(k)) held.set(k, String(r.id));
    }
    const names = missing.filter((t) => !held.has(t.slug)).map((t) => t.name.trim().toLowerCase());
    if (names.length) {
      const near = await db`select distinct p.id, lower(p.name) as name, p.devpost, p.github from people p join edges e on (e.src_id = p.id and e.dst_id = ${personId}) or (e.dst_id = p.id and e.src_id = ${personId})
        where not p.hidden and not e.hidden and lower(p.name) = any(${names}::text[])`;
      for (const t of missing) {
        if (held.has(t.slug)) continue;
        const hits = near.filter((r) => r.name === t.name.trim().toLowerCase());
        // one clear match: exactly one tied person with that name (prefer the one with a Devpost or GitHub profile)
        const strong = hits.filter((r) => r.devpost || r.github);
        const pick = hits.length === 1 ? hits[0] : strong.length === 1 ? strong[0] : null;
        if (pick) held.set(t.slug, String(pick.id));
      }
    }
  }
  for (const t of ties) {
    let id = held.get(t.slug) ?? null;
    if (id) {
      res.matched++;
      // remember the profile on the matched person, so the next post matches by link
      await db`insert into person_links (person_id, platform, handle, url, source) values (${id}, 'linkedin', ${t.slug}, ${t.url}, ${t.postUrl}) on conflict do nothing`.catch(() => null);
    } else {
      const person = await upsertPerson({ name: t.name.slice(0, 120), confidence: 0.7 }, t.postUrl);
      id = person.id; res.created++;
      await db`insert into person_links (person_id, platform, handle, url, source) values (${id}, 'linkedin', ${t.slug}, ${t.url}, ${t.postUrl}) on conflict do nothing`.catch(() => null);
    }
    if (id === personId) continue;
    await addEdge({ src: { kind: 'person', id: personId }, dst: { kind: 'person', id }, kind: 'post_mention', evidence: t.evidence.slice(0, 400), sourceUrl: t.postUrl, confidence: t.role === 'named together' ? 0.7 : 0.8 });
    res.ties++; res.people.push(id);
    if (res.examples.length < 6) res.examples.push({ personId: id, name: t.name, evidence: t.evidence });
  }
  forgetGraphs();
  return res;
}
