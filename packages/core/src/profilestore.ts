import { sql } from './sql';
import type { Page } from './fetch';

/** Stores a public profile page's text (no HTML) as the stored copy agents read and quote from. */
export async function storeProfilePage(p: Page, title: string) {
  let host = ''; try { host = new URL(p.url).host; } catch { /* keep empty */ }
  const md = p.markdown.replace(/\0/g, '').replace(/\S{1500,}/g, (w) => w.slice(0, 200)).slice(0, 20_000);
  await sql()`insert into sources (url, host, title, html, markdown, fetched_at) values (${p.url}, ${host}, ${title.replace(/\0/g, '').slice(0, 300)}, '', ${md}, now())
    on conflict (url) do update set markdown = excluded.markdown, title = excluded.title, fetched_at = now()`;
}
