// Pure helpers for evidence lines (safe to import in the browser).

/** The fact in an evidence line without its label: "Judge: Canada Leader @ IBM" and "Headline: Canada Leader @ IBM" are one fact. */
export function factKey(t: string): string {
  return t.replace(/^\s*[\p{L}][\p{L} ]{0,23}:\s+/u, '').replace(/[\s.…]+$/u, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Two lines state the same fact when they match after their labels, or one is the other cut short. */
export function sameFact(a: string, b: string): boolean {
  const x = factKey(a), y = factKey(b);
  if (!x || !y) return false;
  return x === y || (x.length >= 12 && y.startsWith(x)) || (y.length >= 12 && x.startsWith(y));
}

/** Evidence with repeated facts dropped (the first wording is kept). */
export function dedupeFacts<T extends { text: string }>(list: T[]): T[] {
  const out: T[] = [];
  for (const e of list) if (!out.some((o) => sameFact(o.text, e.text))) out.push(e);
  return out;
}
