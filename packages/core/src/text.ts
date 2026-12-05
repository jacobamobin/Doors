/** Splits prose into sentences without breaking on "6:00 p.m.", "2.0", "e.g." or "Dr." and without dropping any text. */
export function sentencesOf(t: string): string[] {
  const out: string[] = [];
  const re = /[.!?]+(?=\s|$)/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const end = m.index + m[0].length;
    const before = t.slice(start, m.index);
    const after = t.slice(end).trimStart();
    const word = /(\S+)$/.exec(before)?.[1] ?? '';
    // a.m./p.m. and other abbreviations never end a sentence mid-text; "Dr." and "e.g." neither; a lone initial neither.
    if (after && m[0] === '.' && (/^(?:[ap]\.m|e\.g|i\.e|vs|etc|dr|mr|mrs|ms|st|inc|ltd)$/i.test(word) || /^[A-Z]$/.test(word))) continue;
    out.push(t.slice(start, end).trim());
    start = end;
  }
  const rest = t.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

export const twoSentences = (t: string) => sentencesOf(t).slice(0, 2).join(' ').trim();

/** Titles that are redacted placeholders: never shown anywhere. */
export const REDACTED_RE = /\[redacted\]/i;
export const hideRedacted = (name: string): string => name.replace(/\s*\(\s*\[redacted\][^)]*\)/gi, '').replace(/\[redacted\][^,;.]*/gi, '').trim();

/** Walks any answer value and removes "[REDACTED] ..." placeholder titles from every string. */
export function scrubRedacted<T>(v: T): T {
  if (typeof v === 'string') return (REDACTED_RE.test(v) ? hideRedacted(v).replace(/\s{2,}/g, ' ').replace(/\s+([,.;)])/g, '$1') : v) as T;
  if (Array.isArray(v)) return v.map(scrubRedacted) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, scrubRedacted(x)])) as T;
  return v;
}
