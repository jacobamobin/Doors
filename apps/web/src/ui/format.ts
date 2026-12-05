/** "1 event", "2 events"; irregular plurals passed in. */
export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;

/** Agent messages without the queue's own bookkeeping ("(already researched)", "(cached)", …). */
export const cleanMsg = (m: string) =>
  m.replace(/\s*\((?:already [^)]*|cached[^)]*|skipp[^)]*|depth[^)]*|retry[^)]*|dedup[^)]*)\)/gi, '').replace(/\s{2,}/g, ' ').trim();

/** A headline or role only when it is plain text: never a raw array, JSON or a row of emoji. */
export function plain(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim();
  if (!t || /^[[{(]/.test(t) || /[[\]{}]/.test(t) || /^(null|undefined|n\/a)$/i.test(t)) return null;
  const letters = (t.match(/\p{L}/gu) ?? []).length;
  return letters >= Math.min(3, t.length) && letters / t.length > 0.4 ? t : null;
}
