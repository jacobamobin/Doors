/** Splitting answer text on the names core linked (see catalog/mentions.tsx); no name matching of its own. */
export interface Mention { name: string; id: string; kind: 'person' }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Split text on the given names (longest first, whole words only) into strings and mentions. */
export function splitMentions(text: string, mentions: Mention[]): (string | Mention)[] {
  const list = mentions.filter((m) => m.kind === 'person' && m.name && m.id).sort((a, b) => b.name.length - a.name.length);
  if (!text || !list.length) return [text];
  const by = new Map(list.map((m) => [m.name, m]));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${list.map((m) => esc(m.name)).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  const out: (string | Mention)[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    out.push(by.get(m[1])!);
    last = i + m[1].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

