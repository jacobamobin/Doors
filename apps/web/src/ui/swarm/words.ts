/**
 * Plain words for what an agent is doing or has read: "Reading Kaitlyn Chit's Devpost", never a lane's raw line
 * ("Lane 43: fetch_page https://devpost.com/kaitlyn-chit") or a bare url. Pure, so it is tested on its own.
 */
import { hostname } from '../url';

const SITES: [RegExp, string][] = [
  [/(^|\.)devpost\.com$/, 'Devpost'], [/(^|\.)github\.com$/, 'GitHub'], [/(^|\.)linkedin\.com$/, 'LinkedIn'], [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)tiktok\.com$/, 'TikTok'], [/(^|\.)(x|twitter)\.com$/, 'X'], [/(^|\.)(lu\.ma|luma\.com)$/, 'Luma'], [/(^|\.)youtube\.com$/, 'YouTube'],
  [/(^|\.)medium\.com$/, 'Medium'], [/(^|\.)eventbrite\.(com|ca)$/, 'Eventbrite'],
];
/** a known site's name for a host, or null */
export function siteOfHost(host: string | null | undefined): string | null {
  const h = (host ?? '').toLowerCase().replace(/^www\./, '');
  return SITES.find(([re]) => re.test(h))?.[1] ?? null;
}

const cap = (w: string) => (w ? w[0].toUpperCase() + w.slice(1) : w);
/** "kaitlyn-chit" -> "Kaitlyn Chit" (id-like tails dropped); a handle with no separator stays as it is, null */
function nameOf(slug: string): string | null {
  const parts = slug.split(/[-_.]+/).filter((p) => /^[a-z]+$/i.test(p));
  return parts.length >= 2 ? parts.slice(0, 3).map((p) => cap(p.toLowerCase())).join(' ') : null;
}
const possessive = (n: string) => (/s$/i.test(n) ? `${n}'` : `${n}'s`);
/** path words: "ferry-times" -> "Ferry Times" */
const title = (slug: string) => decodeURIComponent(slug).split(/[-_]+/).filter(Boolean).map(cap).join(' ');

/**
 * A page in a few words, from its address alone: "Kaitlyn Chit's Devpost", "lucashjin on X", "a project on
 * Devpost", "octo/repo on GitHub", "an event on Luma", "a page on stephenni.ca".
 */
export function pageWords(url: string | null | undefined): string | null {
  if (!url) return null;
  const host = hostname(url);
  if (!host) return null;
  const h = host.replace(/^www\./, '');
  let path: string[] = [];
  try { path = new URL(url).pathname.split('/').filter(Boolean); } catch { /* not an address */ }
  // an event's own Devpost page: "hackai-summer.devpost.com"
  const sub = /^([\w-]+)\.devpost\.com$/.exec(h);
  if (sub && sub[1] !== 'secure') return `${title(sub[1])} on Devpost`;
  const site = siteOfHost(h);
  if (!site) return `a page on ${h}`;
  if (!path.length) return site;
  // a path that is not a handle or a slug (a stray "https:") names nothing
  if (path.some((p) => /[:%]/.test(p))) return `a page on ${site}`;
  const person = (handle: string) => { const n = nameOf(handle.replace(/^@/, '')); return n ? `${possessive(n)} ${site}` : `${handle.replace(/^@/, '')} on ${site}`; };
  if (site === 'LinkedIn') return path[0] === 'in' && path[1] ? person(path[1]) : path[0] === 'company' && path[1] ? `${title(path[1])} on LinkedIn` : 'a page on LinkedIn';
  // a Devpost slug is not a name ("gg-6zqrfd", "caleb-chin04"): a profile says whose it is only when the slug reads as a name
  if (site === 'Devpost') {
    if (path[0] === 'software') return 'a project on Devpost';
    if (path.length !== 1) return 'a page on Devpost';
    const n = /\d/.test(path[0]) ? null : nameOf(path[0]);
    return n ? `${possessive(n)} Devpost` : 'a profile on Devpost';
  }
  if (site === 'GitHub') return path.length === 1 ? person(path[0]) : `${path[0]}/${path[1]} on GitHub`;
  if (site === 'Luma') return path[0] === 'user' && path[1] ? person(path[1]) : 'an event on Luma';
  if (site === 'X' || site === 'Instagram' || site === 'TikTok') return path.length === 1 ? person(path[0]) : `a post on ${site}`;
  return `a page on ${site}`;
}

const looksRaw = (s: string) => /^(https?:\/\/|www\.)\S+$/i.test(s) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s) || /\blane\s+\d+\s*:/i.test(s) || /\b[a-z]+_[a-z_]+\b/.test(s);

/** a title without an address pasted into it, and one cut short mid-phrase taken back to its last whole part */
function tidy(t: string): string {
  let s = t.replace(/\s*(Register here:?\s*)?https?:\/\/\S*/gi, '').trim();
  if (/…$/.test(s)) { const i = Math.max(s.lastIndexOf(' - '), s.lastIndexOf(' | '), s.lastIndexOf(': ')); s = i >= 12 ? s.slice(0, i) : s; }
  return s.replace(/[\s:;,.\-–|]+$/, '').trim() || t;
}

/** A page row's name: its own title when that reads as words, else words made from its address. Never raw. */
export function rowTitle(a: { title?: string | null; shortTitle?: string | null; url?: string | null; label?: string; source?: string }): string {
  const t = tidy((a.shortTitle ?? a.title ?? '').trim());
  if (t && !looksRaw(t)) return t;
  const w = pageWords(a.url) ?? pageWords(/https?:\/\/[^\s)]+/.exec(`${a.label ?? ''} ${t}`)?.[0]);
  // a handle keeps its own spelling ("jacobmobin0 on GitHub"); anything else starts with a capital
  if (w) return /^\S*[\d_]\S* on /.test(w) ? w : cap(w);
  const l = (a.label ?? '').replace(/^(Reading|Read|Searching for)\s+/i, '').replace(/^[A-Za-z ]+:\s*/, '').trim();
  return l && !looksRaw(l) ? l : a.source && !looksRaw(a.source) ? a.source : 'A page';
}

export interface StepLike { tool: string; toolName?: string; query?: string | null; url?: string | null; host?: string | null; status?: string; finding?: { claim: string; verified: boolean } | null }
/** One tool call as a sentence: "Reading Kaitlyn Chit's Devpost", "Searched for “Ada Lovelace Toronto”", "Saved a finding". */
export function stepWords(s: StepLike): string {
  const now = s.status === 'running';
  const bad = s.status === 'failed' || s.status === 'error';
  const page = pageWords(s.url) ?? (s.host ? `a page on ${s.host}` : null);
  switch (s.tool) {
    case 'search': return s.query ? `${now ? 'Searching' : 'Searched'} for “${s.query.replace(/["“”]/g, '')}”` : now ? 'Searching the web' : 'Searched the web';
    case 'fetch': if (bad) return page ? `Could not read ${page}` : 'Could not read a page';
      return page ? `${now ? 'Reading' : 'Read'} ${page}` : now ? 'Reading a page' : 'Read a page';
    case 'read': return s.toolName === 'list_links' ? (page ? `Listed the links on ${page}` : 'Listed the links on a page') : page ? `${now ? 'Fetching' : 'Fetched'} ${page}` : 'Fetched a page';
    case 'save': return s.finding ? s.finding.claim : now ? 'Saving a finding' : 'Saved a finding';
    case 'verify': return s.finding?.verified ? 'Checked a finding against its source' : 'Checking a finding against its source';
    case 'think': return 'Planning the next step';
    default: return page ? `Working on ${page}` : 'Working';
  }
}
