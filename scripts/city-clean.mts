// Usage: tsx scripts/city-clean.mts   Re-checks every stored city event with the strict rules (distance, wrong-city names, strict tech test, Qwen for weak cases).
// Rows that fail are hidden (events.city_hidden = true), never deleted. Re-runnable.
import { classifyTech, isHackathon, isJunkTitle, keepArea, qwenTech, sql, wrongCity } from '../packages/core/src/index';
const db = sql();
const rows = await db`select id, name, lat, lng, place_name, source, tags from events where city and not city_hidden`;
const hide: { id: string; why: string; name: string }[] = [];
const weak: typeof rows = [];
for (const r of rows) {
  if (isJunkTitle(r.name)) { hide.push({ id: r.id, why: 'junk title', name: r.name }); continue; }
  if (r.lat == null ? !isHackathon(r.name, r.source) : !keepArea(r.lat, r.lng, isHackathon(r.name, r.source))) { hide.push({ id: r.id, why: 'distance', name: r.name }); continue; }
  if (wrongCity(r.name, r.place_name)) { hide.push({ id: r.id, why: 'other city', name: r.name }); continue; }
  const v = classifyTech({ name: r.name, calendarName: null, calendarDesc: null });
  if (v === 'no') hide.push({ id: r.id, why: 'not tech', name: r.name });
  else if (v === 'unclear' && !(r.tags as string[]).includes('hackathon') && r.source !== 'devpost') weak.push(r);
}
let qwenNo = 0;
if (process.env.QWEN_BASE_URL) for (let i = 0; i < weak.length; i += 25) {
  const b = weak.slice(i, i + 25);
  const out = await qwenTech(b.map((r) => r.name)).catch(() => b.map(() => true));
  b.forEach((r, n) => { if (!out[n]) { hide.push({ id: r.id, why: 'qwen: not clearly tech', name: r.name }); qwenNo++; } });
}
if (hide.length) await db`update events set city_hidden = true where id = any(${hide.map((h) => h.id)}::uuid[])`;
const by: Record<string, number> = {}; for (const h of hide) by[h.why] = (by[h.why] ?? 0) + 1;
console.log(`checked ${rows.length}, hidden ${hide.length}`, by, `(weak cases asked to Qwen: ${weak.length}, said no: ${qwenNo})`);
console.log('examples:', hide.slice(0, 25).map((h) => `${h.why}: ${h.name}`));
const [t] = await db`select count(*)::int n from events where city and not city_hidden`; console.log('visible city events now', t.n);
await db.end();
