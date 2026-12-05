import { searchWeb, sql, type Handler, type JobSpec } from '@rooms/core';

/** payload: { placeId }. Searches the web for who runs the place and hands the top pages to the web_page extractor. */
/** Public pages that state who runs a company, for companies the demo depends on. Anything else is found by web search. */
const COMPANY_SEEDS: Record<string, string[]> = {
  'company:stan': ['https://stan.store/about', 'https://hackai-toronto.devpost.com/'],
};

export const placeResearch: Handler = async (payload, ctx) => {
  const placeId = String(payload.placeId);
  const [pl] = await sql()`select name, address, external_id from places where id = ${placeId}`;
  if (!pl) throw new Error('unknown place');
  const label = String(payload.query ?? pl.name);
  await ctx.emit('place', `Searching the web for who runs ${label}`);
  const seeds = COMPANY_SEEDS[String(pl.external_id)];
  if (seeds)
    return {
      nodes: [{ kind: 'place', id: placeId }],
      next: seeds.map((u) => ({ kind: 'web_page' as const, key: `${placeId}:${u}`, payload: { url: u, placeId } })),
      summary: `${label}: ${seeds.length} ${seeds.length === 1 ? 'page' : 'pages'} to read`,
    };
  const hits = await searchWeb(`"${label}" team OR organizers OR founders OR staff`, 5);
  const next: JobSpec[] = hits.filter((h) => /^https?:/.test(h.url)).slice(0, 3)
    .map((h) => ({ kind: 'web_page', key: `${placeId}:${h.url}`, payload: { url: h.url, placeId } }));
  return { nodes: [{ kind: 'place', id: placeId }], next, summary: `${label}: ${next.length} ${next.length === 1 ? 'page' : 'pages'} to read` };
};
