// Usage: tsx --env-file=.env scripts/merge-person-dupes.mts [--apply]
// Merges known duplicate person rows into one, safely and without deleting anything. Dry run by default (prints the plan, writes nothing).
// For each loser: edges, person_links, company_people, project_members, niche_people, post_mentions, event_posts, intros, StreetPass
// encounters and session_items are repointed to the winner (a row that would collide with one the winner already has is soft-hidden or left
// on the loser); missing profile fields are copied to the winner; the loser is hidden (people.hidden = true). A loser that is a session's,
// an account's or a StreetPass opt-in's own person is skipped. Also fixes the HackAI Toronto end time (Luma: Sun Dec 6, 3:00 p.m. ET).
// Everything for one group runs in one transaction.
import { sql } from '../packages/core/src/index';

const apply = process.argv.includes('--apply');
const GROUPS: { label: string; winner: string; losers: string[] }[] = [
  // Devpost-backed (Bin Buddy, GitHub, mutual follow) <- the empty LinkedIn post mention (linkedin.com/in/aathi-ananth)
  { label: 'Aathithya Ananth', winner: 'c0f6b2c5-be47-41db-8a49-42a0da557b17', losers: ['08ac7219-da0a-4f93-89ca-9b9f72f71a80'] },
  // Publicus CTO: three judge rows from Devpost pages, a Luma guest row and the LinkedIn post mention (Joe Noss's Publicus post)
  { label: 'Akash Shetty', winner: '08d3367c-08dd-4d56-849a-fdb7c7b3caa7', losers: ['fcb64485-c0b7-4fcc-97c3-4e674e243b89', '5c4c6994-63b3-498e-9bc2-8c4737e0a174', '7388d226-3573-4c3c-be8c-4f300f4c5995', '09f3c743-183a-4f25-b490-2ad7b4a56595'] },
  // Devpost/GitHub-backed (FireFinder) <- two SOON Hackathon judge rows
  { label: 'Arhum Shahzad', winner: '399cba9a-fd3f-4f85-9068-d050aaf54c34', losers: ['f667704d-a39c-43a7-ba73-f743983fdc73', '6dbd791d-548e-4277-b9c0-4d37755bb5d0'] },
  // the founder's own row <- a second "Jacob Mobin" row (skipped automatically if it owns a session or account)
  { label: 'Jacob Mobin', winner: 'b57501fd-bb7f-4a53-8770-2a661b45f96a', losers: ['7b003c86-1b27-4ed3-9bc6-fa652d480f8e'] },
];
const HACKAI = { id: '2ea644e0-23f8-49e1-876c-5641d199fbf1', from: '2026-12-07T01:00:00.000Z', to: '2026-12-06T20:00:00.000Z' };
const FIELDS = ['headline', 'photo_url', 'devpost', 'github', 'linkedin', 'x', 'instagram', 'site', 'email', 'location', 'bio', 'company', 'job_title', 'school', 'public_role'] as const;

const db = sql();
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
type Tx = typeof db;

async function plan(t: Tx, w: string, l: string) {
  const one = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  return {
    edgesSrc: await one(t`select count(*)::int n from edges where src_id = ${l}`),
    edgesDst: await one(t`select count(*)::int n from edges where dst_id = ${l}`),
    edgesCollide: await one(t`select count(*)::int n from edges e where (e.src_id = ${l} and (e.dst_id = ${w} or exists (select 1 from edges x where x.src_kind = e.src_kind and x.src_id = ${w} and x.dst_kind = e.dst_kind and x.dst_id = e.dst_id and x.kind = e.kind and x.source_url = e.source_url)))
      or (e.dst_id = ${l} and (e.src_id = ${w} or exists (select 1 from edges x where x.src_kind = e.src_kind and x.src_id = e.src_id and x.dst_kind = e.dst_kind and x.dst_id = ${w} and x.kind = e.kind and x.source_url = e.source_url)))`),
    links: await one(t`select count(*)::int n from person_links where person_id = ${l}`),
    companies: await one(t`select count(*)::int n from company_people where person_id = ${l}`),
    projects: await one(t`select count(*)::int n from project_members where person_id = ${l}`),
    niches: await one(t`select count(*)::int n from niche_people where person_id = ${l}`),
    mentions: await one(t`select count(*)::int n from post_mentions where person_id = ${l}`),
    posts: await one(t`select count(*)::int n from event_posts where person_id = ${l}`),
    intros: await one(t`select count(*)::int n from intros where bridge_person_id = ${l}`),
    passes: await one(t`select count(*)::int n from streetpass_encounters where a_person = ${l} or b_person = ${l}`),
    sessionItems: await one(t`select count(*)::int n from session_items where kind = 'person' and node_id = ${l}`),
  };
}

async function mergeOne(t: Tx, w: string, l: string) {
  // edges: repoint unless the winner already has the same edge (or it would become a self-loop); those are soft-hidden instead
  await t`update edges e set src_id = ${w} where e.src_id = ${l} and e.dst_id <> ${w} and not exists (select 1 from edges x where x.src_kind = e.src_kind and x.src_id = ${w} and x.dst_kind = e.dst_kind and x.dst_id = e.dst_id and x.kind = e.kind and x.source_url = e.source_url)`;
  await t`update edges set hidden = true where src_id = ${l}`;
  await t`update edges e set dst_id = ${w} where e.dst_id = ${l} and e.src_id <> ${w} and not exists (select 1 from edges x where x.src_kind = e.src_kind and x.src_id = e.src_id and x.dst_kind = e.dst_kind and x.dst_id = ${w} and x.kind = e.kind and x.source_url = e.source_url)`;
  await t`update edges set hidden = true where dst_id = ${l}`;
  await t`update person_links l set person_id = ${w} where l.person_id = ${l} and not exists (select 1 from person_links x where x.person_id = ${w} and x.platform = l.platform and x.url = l.url)`;
  await t`update company_people c set person_id = ${w} where c.person_id = ${l} and not exists (select 1 from company_people x where x.person_id = ${w} and x.company_id = c.company_id)`;
  await t`update project_members m set person_id = ${w} where m.person_id = ${l} and not exists (select 1 from project_members x where x.person_id = ${w} and x.project_id = m.project_id)`;
  await t`update niche_people n set person_id = ${w} where n.person_id = ${l} and not exists (select 1 from niche_people x where x.person_id = ${w} and x.niche = n.niche)`;
  await t`update post_mentions set person_id = ${w} where person_id = ${l}`;
  await t`update event_posts set person_id = ${w} where person_id = ${l}`;
  await t`update intros set bridge_person_id = ${w} where bridge_person_id = ${l}`;
  await t`update streetpass_encounters set a_person = ${w} where a_person = ${l}`;
  await t`update streetpass_encounters set b_person = ${w} where b_person = ${l}`;
  await t`update session_items i set node_id = ${w} where i.kind = 'person' and i.node_id = ${l} and not exists (select 1 from session_items x where x.session_id = i.session_id and x.kind = 'person' and x.node_id = ${w})`;
  // missing profile fields come from the loser; the higher confidence is kept
  for (const f of FIELDS) await t.unsafe(`update people w set ${f} = l.${f} from people l where w.id = $1 and l.id = $2 and w.${f} is null and l.${f} is not null`, [w, l]);
  await t`update people w set confidence = greatest(w.confidence, l.confidence) from people l where w.id = ${w} and l.id = ${l}`;
  await t`update people set hidden = true where id = ${l}`;
}

for (const grp of GROUPS) {
  const rows = await db`select id, name, hidden, confidence, devpost, github, linkedin, headline from people where id = any(${[grp.winner, ...grp.losers]}::uuid[])`;
  const win = rows.find((r) => r.id === grp.winner);
  console.log(`\n== ${grp.label}: winner ${grp.winner} ${win ? `(${win.name}; devpost ${win.devpost ?? '-'}, github ${win.github ?? '-'}, hidden ${win.hidden})` : 'NOT FOUND'}`);
  if (!win || win.hidden) { console.log('   skipped: winner missing or hidden'); continue; }
  const losers: string[] = [];
  for (const l of grp.losers) {
    const r = rows.find((x) => x.id === l);
    if (!r) { console.log(`   loser ${l}: not found, skipped`); continue; }
    if (norm(r.name) !== norm(win.name)) { console.log(`   loser ${l}: name "${r.name}" differs, skipped`); continue; }
    const [own] = await db`select (select count(*)::int from sessions where person_id = ${l}) s, (select count(*)::int from accounts where person_id = ${l}) a, (select count(*)::int from streetpass_optin where person_id = ${l}) o`;
    if (own.s || own.a || own.o) { console.log(`   loser ${l}: owns ${own.s} session(s), ${own.a} account(s), ${own.o} StreetPass opt-in(s); skipped`); continue; }
    console.log(`   loser ${l} (${r.headline ?? 'no headline'}; hidden ${r.hidden}):`, JSON.stringify(await plan(db, grp.winner, l)));
    losers.push(l);
  }
  if (apply && losers.length) {
    await db.begin(async (t) => { for (const l of losers) await mergeOne(t as unknown as Tx, grp.winner, l); });
    console.log(`   merged ${losers.length} into ${grp.winner}`);
  }
}

const [ev] = await db`select id, name, starts_at, ends_at from events where id = ${HACKAI.id}`;
console.log(`\n== ${ev?.name ?? 'HackAI'}: starts ${ev?.starts_at?.toISOString?.()}, ends ${ev?.ends_at?.toISOString?.()} -> ends ${HACKAI.to} (Luma: Fri Dec 4 8:00 p.m. to Sun Dec 6 3:00 p.m. ET)`);
console.log(`   SQL: update events set ends_at = '${HACKAI.to}' where id = '${HACKAI.id}' and ends_at = '${HACKAI.from}';`);
if (apply && ev) {
  const r = await db`update events set ends_at = ${HACKAI.to} where id = ${HACKAI.id} and ends_at = ${HACKAI.from} returning id`;
  console.log(`   updated ${r.length} row`);
}
console.log(apply ? '\nApplied. Restart nothing: graphs are re-read within seconds.' : '\nDry run: nothing written. Run with --apply to merge.');
await db.end();
process.exit(0);
