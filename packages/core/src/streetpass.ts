// StreetPass: opt-in "who did I cross paths with". Pings ride on the session's location call while StreetPass is on; each ping is matched
// against other opted-in people's pings in one query (about 40 m and 5 minutes apart, or both at the same small event that is on now).
// A ping stores only the person, a coarse position (rounded to 4 decimals, about 11 m) and the time; pings are kept 24 hours. The derived
// encounter is kept until the person asks to forget it ("Forget my passes" deletes both). See README "StreetPass and privacy".
import { sql } from './sql';
import { isLocationLike } from './employment';
import { getSession } from './sessions';
import { forgetGraphs } from './db';
import { strengthOf, type GraphPass, type PassStrength } from './passrule';
import type { Graph } from './types';

export interface PassOut {
  personId: string;
  name: string;
  photoUrl: string | null;
  role: string | null;
  eventId: string | null;
  eventName: string | null;
  placeId: string | null;
  placeName: string | null;
  lat: number | null;
  lng: number | null;
  firstAt: string;
  lastAt: string;
  minutes: number;
  count: number;
  strength: PassStrength;
  /** Sample data for a demo: the UI marks it, and it is never presented as a real record. */
  demo: boolean;
}
export interface StreetPassState { enabled: boolean; since: string | null; encounters: PassOut[] }

/** Pings older than this are deleted. */
export const PING_RETENTION_HOURS = 24;
/** Stored positions are rounded to this many decimals (about 11 m): enough for the 40 m rule, no finer. */
export const PING_DECIMALS = 4;
export const coarse = (v: number) => Math.round(v * 10 ** PING_DECIMALS) / 10 ** PING_DECIMALS;
/** A ping this old is expired (deleted on the next ping anywhere). */
export const pingExpired = (at: Date | string, now = Date.now()) => now - new Date(at).getTime() > PING_RETENTION_HOURS * 3600_000;

const metres = (aLat: number, aLng: number, bLat: number, bLng: number) =>
  6371000 * 2 * Math.asin(Math.sqrt(Math.sin(((bLat - aLat) * Math.PI) / 360) ** 2 + Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(((bLng - aLng) * Math.PI) / 360) ** 2));
/**
 * The pass rule, as recordPing's SQL applies it (pure, for tests): two opted-in people's pings are a pass when they are within PASS_METRES
 * (40 m) and PASS_MINUTES (5 min) of each other, or both are at the same small event (60 registered or fewer) that is on now.
 * Dwell then sets the strength (passrule.strengthOf): under 3 min brief, 3-20 min talked, over 20 min or 3+ separate times hung out.
 */
export function isPass(a: { lat: number; lng: number; at: number; eventId?: string | null }, b: { lat: number; lng: number; at: number; eventId?: string | null }, smallEvent = false): boolean {
  if (Math.abs(a.at - b.at) > PASS_MINUTES * 60_000) return false;
  if (smallEvent && a.eventId && a.eventId === b.eventId) return true;
  return metres(coarse(a.lat), coarse(a.lng), coarse(b.lat), coarse(b.lng)) <= PASS_METRES;
}
/** Two pings this close in metres and minutes are a pass. */
export const PASS_METRES = 40;
export const PASS_MINUTES = 5;
/** An event with this many registered or fewer counts as "small": being there together is a pass without the 40 m test. */
const SMALL_EVENT = 60;

const iso = (d: unknown) => new Date(d as string).toISOString();

/**
 * StreetPass belongs to the visitor, never to the public person they picked (many visitors can pick the same profile):
 * 'a:<account id>' when the session is signed in to an account, else 's:<session id>'. The person is who that visitor appears as.
 */
export interface Owner { personId: string | null; test: boolean; visitor: string }
export async function ownerOf(sessionId: string): Promise<Owner | null> {
  const s = await getSession(sessionId);
  if (!s) return null;
  const [a] = await sql()`select account_id from account_sessions where session_id = ${sessionId} order by created_at desc limit 1`.catch(() => []);
  return { personId: (s.person_id as string | null) ?? null, test: !!s.test, visitor: a?.account_id ? `a:${a.account_id}` : `s:${sessionId}` };
}

export async function streetPassEnabled(visitor: string): Promise<boolean> {
  const [r] = await sql()`select enabled from streetpass_optin where visitor = ${visitor}`;
  return !!r?.enabled;
}

/** Turns StreetPass on or off for the session's person. Off stops recording at once; earlier passes stay until forgotten. */
export async function setStreetPass(sessionId: string, enabled: boolean): Promise<{ ok: true; enabled: boolean } | { error: string }> {
  const o = await ownerOf(sessionId);
  if (!o) return { error: 'unknown session' };
  if (!o.personId) return { error: 'pick who you are first' };
  const db = sql();
  if (enabled) {
    const [s] = await db`select lat, lng from sessions where id = ${sessionId}`;
    if (s?.lat == null || s?.lng == null) return { error: 'Turn location on first' };
  }
  await db`insert into streetpass_optin (visitor, person_id, session_id, enabled, since, demo) values (${o.visitor}, ${o.personId}, ${sessionId}, ${enabled}, now(), false)
    on conflict (visitor) do update set enabled = excluded.enabled, session_id = excluded.session_id, person_id = excluded.person_id,
      since = case when streetpass_optin.enabled = excluded.enabled then streetpass_optin.since else now() end, demo = false`;
  if (!enabled) await db`delete from streetpass_pings where visitor = ${o.visitor}`;
  forgetGraphs();
  return { ok: true, enabled };
}

/** "Forget my passes": deletes every real encounter and ping of this visitor (and turns recording off). Sample passes are shared and stay. */
export async function forgetStreetPass(sessionId: string, deps: { owner?: typeof ownerOf; db?: ReturnType<typeof sql> } = {}): Promise<{ ok: true; deleted: number } | { error: string }> {
  const o = await (deps.owner ?? ownerOf)(sessionId);
  if (!o) return { error: 'unknown session' };
  const db = deps.db ?? sql();
  const gone = await db`delete from streetpass_encounters where a_visitor = ${o.visitor} or b_visitor = ${o.visitor} returning id`;
  await db`delete from streetpass_pings where visitor = ${o.visitor}`;
  await db`update streetpass_optin set enabled = false, since = now() where visitor = ${o.visitor}`;
  if (!deps.db) forgetGraphs();
  return { ok: true, deleted: gone.length };
}

/**
 * Every encounter of a visitor, newest first, with the other person's name, photo and role. Real passes are the visitor's own;
 * sample passes (demo, only with `demo: true`) belong to the person the visitor picked.
 */
export async function listPasses(owner: { visitor: string; personId: string | null }, opts: { demo: boolean; limit?: number }): Promise<PassOut[]> {
  const v = owner.visitor, pid = owner.personId ?? '00000000-0000-0000-0000-000000000000';
  const rows = await sql()`select x.*, p.name, p.photo_url, p.public_role, p.job_title, p.company, p.headline, p.location,
      ev.name as event_name, coalesce(x.place_id, ev.place_id) as pid, pl.name as place_name
    from (select case when a_visitor = ${v} then b_person when b_visitor = ${v} then a_person when a_person = ${pid}::uuid then b_person else a_person end as other, *
          from streetpass_encounters
          where (a_visitor = ${v} or b_visitor = ${v}) or (${opts.demo} and demo and (a_person = ${pid}::uuid or b_person = ${pid}::uuid))) x
    join people p on p.id = x.other and not p.hidden
    left join events ev on ev.id = x.event_id
    left join places pl on pl.id = coalesce(x.place_id, ev.place_id)
    order by x.last_at desc limit ${opts.limit ?? 200}`;
  return rows.map((r) => {
    const minutes = Math.round((Number(r.seconds) / 60) * 10) / 10;
    const count = Number(r.count);
    return {
      personId: r.other, name: r.name, photoUrl: r.photo_url ?? null,
      // a location in the headline ("toronto") is not a role
      role: [r.public_role, r.job_title && r.company ? `${r.job_title} at ${r.company}` : null, r.headline].find((x) => x && !isLocationLike(x, r.location)) ?? null,
      eventId: r.event_id ?? null, eventName: r.event_name ?? null, placeId: r.pid ?? null, placeName: r.place_name ?? null,
      lat: r.lat ?? null, lng: r.lng ?? null, firstAt: iso(r.first_at), lastAt: iso(r.last_at), minutes, count,
      strength: strengthOf(minutes, count), demo: !!r.demo,
    };
  });
}

/** Real passes first; sample (demo) passes only in demo mode (?demo=1) and only when the person has no real ones. */
export async function passesFor(owner: { visitor: string; personId: string | null }, demo = false): Promise<PassOut[]> {
  const all = await listPasses(owner, { demo });
  const real = all.filter((p) => !p.demo);
  return real.length || !demo ? real : all;
}

/** The passes of a session's visitor (see passesFor). */
export async function passesForSession(sessionId: string, demo = false): Promise<PassOut[]> {
  const o = await ownerOf(sessionId);
  return o?.personId ? passesFor(o, demo) : [];
}

export async function streetPassState(sessionId: string, demo = false): Promise<StreetPassState | null> {
  const o = await ownerOf(sessionId);
  if (!o) return null;
  if (!o.personId) return { enabled: false, since: null, encounters: [] };
  const [opt] = await sql()`select enabled, since from streetpass_optin where visitor = ${o.visitor}`;
  return { enabled: !!opt?.enabled, since: opt?.since ? iso(opt.since) : null, encounters: await passesFor(o, demo) };
}

export const toGraphPass = (p: PassOut): GraphPass => ({
  personId: p.personId, eventId: p.eventId, eventName: p.eventName, placeName: p.placeName, firstAt: p.firstAt, lastAt: p.lastAt, minutes: p.minutes, count: p.count, demo: p.demo,
});

/**
 * The graph as StreetPass answers see it: every pass of the owner, sample ones included, and the people in them. Only used inside
 * StreetPass answers, so sample passes never change door tiers, routes or answers anywhere else.
 */
export async function withAllPasses(g: Graph, sessionId: string, demo = false): Promise<{ g: Graph; passes: PassOut[] }> {
  if (!g.meId) return { g, passes: [] };
  const passes = await passesForSession(sessionId, demo);
  const people = { ...g.people };
  if (passes.some((p) => !people[p.personId])) {
    const { personOf } = await import('./db');
    const ids = [...new Set(passes.filter((p) => !people[p.personId]).map((p) => p.personId))];
    for (const r of await sql()`select * from people where id = any(${ids}::uuid[]) and not hidden`) people[r.id] = personOf(r);
  }
  return { g: { ...g, people, streetpass: passes.map(toGraphPass) }, passes };
}

/**
 * Records one location ping for a person who has StreetPass on and matches it, in one statement, against other opted-in people's pings
 * within PASS_METRES and PASS_MINUTES (or at the same small event that is on now). Each match creates or extends that pair's encounter for
 * the day: pings minutes apart add the time between them; a gap over 10 minutes is a new meeting (count + 1).
 * Returns the people newly met by this ping. Test sessions record nothing.
 */
export async function recordPing(sessionId: string, latIn: number, lngIn: number, opts: { testToken?: boolean; owner?: typeof ownerOf; db?: ReturnType<typeof sql> } = {}): Promise<{ personId: string; fresh: boolean }[]> {
  const o = await (opts.owner ?? ownerOf)(sessionId);
  const db = opts.db ?? sql();
  // Test sessions record nothing, unless the caller proved the dev test token (two test browsers at a fake position).
  if (!o?.personId || (o.test && !opts.testToken)) return [];
  const [opt] = await db`select enabled from streetpass_optin where visitor = ${o.visitor}`;
  if (!opt?.enabled) return [];
  const lat = coarse(latIn), lng = coarse(lngIn);
  const dLat = PASS_METRES / 111_000, dLng = PASS_METRES / (111_000 * Math.cos((lat * Math.PI) / 180));
  const rows = await db`with here as (
      select id as event_id, place_id from events
      where merged_into is null and lat is not null and lng is not null and starts_at is not null and starts_at <= now()
        and coalesce(ends_at, starts_at + (case when kind = 'hackathon' then interval '48 hours' else interval '4 hours' end)) >= now()
        and 6371000 * 2 * asin(sqrt(power(sin(radians(lat - ${lat}) / 2), 2) + cos(radians(${lat})) * cos(radians(lat)) * power(sin(radians(lng - ${lng}) / 2), 2))) <= 300
      order by starts_at desc limit 1),
    me as (
      insert into streetpass_pings (visitor, person_id, lat, lng, event_id) values (${o.visitor}, ${o.personId}, ${lat}, ${lng}, (select event_id from here))
      returning visitor, person_id, lat, lng, event_id, at),
    small as (
      select ev.id from events ev join me on me.event_id = ev.id where coalesce(ev.attendee_count, 0) <= ${SMALL_EVENT} and ev.url not like '%devpost.com%'),
    hits as (
      -- The other visitor's latest person in the window (one row per visitor). Two visitors who picked the same profile never pass each other.
      select distinct on (p.visitor) p.visitor as other_v, p.person_id as other from streetpass_pings p cross join me
      join streetpass_optin o on o.visitor = p.visitor and o.enabled
      where p.visitor <> me.visitor and p.person_id <> me.person_id
        and p.at between me.at - make_interval(mins => ${PASS_MINUTES}) and me.at + make_interval(mins => ${PASS_MINUTES})
        and ((p.lat between me.lat - ${dLat} and me.lat + ${dLat} and p.lng between me.lng - ${dLng} and me.lng + ${dLng}
              and 6371000 * 2 * asin(sqrt(power(sin(radians(p.lat - me.lat) / 2), 2) + cos(radians(me.lat)) * cos(radians(p.lat)) * power(sin(radians(p.lng - me.lng) / 2), 2))) <= ${PASS_METRES})
          or (me.event_id is not null and p.event_id = me.event_id and exists (select 1 from small)))
      order by p.visitor, p.at desc)
    insert into streetpass_encounters (a_visitor, b_visitor, a_person, b_person, event_id, place_id, lat, lng, first_at, last_at, seconds, count, demo, day)
    select least(me.visitor, hits.other_v), greatest(me.visitor, hits.other_v),
      case when me.visitor < hits.other_v then me.person_id else hits.other end, case when me.visitor < hits.other_v then hits.other else me.person_id end,
      me.event_id, (select place_id from here), me.lat, me.lng, me.at, me.at, 30, 1, false, (me.at at time zone 'America/Toronto')::date
    from hits cross join me
    on conflict (a_visitor, b_visitor, (coalesce(event_id, '00000000-0000-0000-0000-000000000000'::uuid)), day) do update set
      seconds = streetpass_encounters.seconds + case when excluded.last_at - streetpass_encounters.last_at <= interval '10 minutes'
        then greatest(0, least(300, extract(epoch from excluded.last_at - streetpass_encounters.last_at)))::int else 30 end,
      count = streetpass_encounters.count + case when excluded.last_at - streetpass_encounters.last_at > interval '10 minutes' then 1 else 0 end,
      last_at = greatest(streetpass_encounters.last_at, excluded.last_at),
      -- Each side shows as the person its visitor has picked now.
      a_person = excluded.a_person, b_person = excluded.b_person
    returning case when a_visitor = ${o.visitor} then b_person else a_person end as other, (xmax = 0) as fresh`;
  // Retention: pings live 48 hours.
  await db`delete from streetpass_pings where at < now() - make_interval(hours => ${PING_RETENTION_HOURS})`.catch(() => {});
  if (rows.length && !opts.db) forgetGraphs();
  return rows.map((r) => ({ personId: r.other as string, fresh: !!r.fresh }));
}
