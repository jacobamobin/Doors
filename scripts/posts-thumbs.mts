// Usage: tsx --env-file=.env scripts/posts-thumbs.mts [--limit=300] [--minutes=6]
// One small preview image per visible public post, from the platform's own preview URL (YouTube oEmbed thumbnail, LinkedIn post image,
// any thumb_url an embed gave). Fetched once, resized to at most 480 px wide WebP under 60 KB, stored in post_thumbs and served by
// /api/posts/:id/thumb. Images only (never video), never a profile photo, and nothing looks at what is in the image.
import sharp from 'sharp';
import { db, enrichOne, log, Semaphore, type PostRow } from './posts-lib.mts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const limit = Number(arg('limit', '300')), deadline = Date.now() + Number(arg('minutes', '6')) * 60_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// LinkedIn posts read before the parser kept the post image: read again (from the disk cache when there is one).
const li = await db<PostRow[]>`select id, url, platform, author_handle, author_name, caption, posted_at, enrich_attempts from event_posts
  where platform = 'linkedin' and not hidden and thumb_url is null and enrich_status = 'ok' limit ${limit}`;
for (const p of li) {
  if (Date.now() > deadline) break;
  const r = await enrichOne(p).catch(() => null);
  if (r?.status === 'ok' && r.data.thumbUrl) await db`update event_posts set thumb_url = ${r.data.thumbUrl} where id = ${p.id}`;
}

const rows = await db<{ id: string; thumb_url: string }[]>`select p.id, p.thumb_url from event_posts p
  where not p.hidden and p.thumb_url like 'https://%' and not exists (select 1 from post_thumbs t where t.post_id = p.id)
  order by p.posted_at desc nulls last limit ${limit}`;
log(`${rows.length} previews to fetch`);
const pool = new Semaphore(3);
let ok = 0, failed = 0, bytes = 0;
await Promise.all(rows.map((r) => pool.run(async () => {
  if (Date.now() > deadline) return;
  try {
    const res = await fetch(r.thumb_url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) { failed++; return; }
    const raw = Buffer.from(await res.arrayBuffer());
    if (raw.length > 8_000_000) { failed++; return; }
    let q = 62, out = await sharp(raw).rotate().resize({ width: 480, withoutEnlargement: true }).webp({ quality: q }).toBuffer();
    while (out.length > 60_000 && q > 25) { q -= 12; out = await sharp(raw).rotate().resize({ width: 400, withoutEnlargement: true }).webp({ quality: q }).toBuffer(); }
    if (out.length > 60_000) { failed++; return; }
    const meta = await sharp(out).metadata();
    await db`insert into post_thumbs (post_id, mime, bytes, width, source_url) values (${r.id}, 'image/webp', ${out}, ${meta.width ?? null}, ${r.thumb_url})
      on conflict (post_id) do nothing`;
    ok++; bytes += out.length;
  } catch { failed++; }
})));
const [t] = await db`select count(*)::int as n from post_thumbs`;
log(`stored ${ok} previews (avg ${ok ? Math.round(bytes / ok / 1024) : 0} KB), failed ${failed}; total ${t.n}`);
await db.end();
