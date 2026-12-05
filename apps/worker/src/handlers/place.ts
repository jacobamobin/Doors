import { searchWeb, sql, type Handler, type JobSpec } from '@rooms/core';

/** payload: { placeId }. Searches the web for who runs the place and hands the top pages to the web_page extractor. */
export const placeResearch: Handler = async (payload, ctx) => {
  const placeId = String(payload.placeId);
  const [pl] = await sql()`select name, address from places where id = ${placeId}`;
  if (!pl) throw new Error('unknown place');
  const label = String(payload.query ?? pl.name);
  await ctx.emit('place', `Searching for who runs ${label}`);
  const hits = await searchWeb(`"${label}" team OR organizers OR founders OR staff`, 5);
  const next: JobSpec[] = hits.filter((h) => /^https?:/.test(h.url)).slice(0, 3)
    .map((h) => ({ kind: 'web_page', key: `${placeId}:${h.url}`, payload: { url: h.url, placeId } }));
  return { nodes: [{ kind: 'place', id: placeId }], next, summary: `${label}: ${next.length} pages to read` };
};
