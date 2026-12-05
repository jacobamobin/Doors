import { randomBytes } from 'node:crypto';
import { sql } from './sql';
import { loadGraph } from './db';
import { sharedHistory } from './graph';
import { inGraph } from './blocks';
import type { NodeRef } from './types';

/** What the intro page shows. Same shape as the front end's IntroPayload. */
export interface IntroPayload {
  me: string;
  bridge: { id: string; name: string; photoUrl: string | null };
  about: { id: string; name: string; photoUrl: string | null } | null;
  target: string;
  evidence: { text: string; url: string }[];
  blurb: string;
}
export interface IntroRecord { status: 'open' | 'yes' | 'no'; payload: IntroPayload; targetRef: NodeRef }

export async function createIntro(a: { sessionId: string; bridgeId: string; aboutId?: string | null; target: NodeRef; blurb?: string }): Promise<{ token: string; path: string; payload: IntroPayload } | null> {
  const g = await loadGraph(a.sessionId).catch(() => null);
  if (!g || !g.people[a.bridgeId] || !inGraph(g, a.target)) return null;
  const about = a.aboutId ? g.people[a.aboutId] ?? null : null;
  const evidence: IntroPayload['evidence'] = [];
  if (about) {
    for (const e of g.edges)
      if (e.kind === 'teammate' && ((e.src.id === a.bridgeId && e.dst.id === about.id) || (e.dst.id === a.bridgeId && e.src.id === about.id))) evidence.push({ text: e.evidence, url: e.sourceUrl });
    for (const ev of sharedHistory(g, a.bridgeId, about.id).events.slice(0, 2)) evidence.push({ text: `Both at ${ev.name}`, url: ev.sourceUrl });
  } else {
    for (const e of g.edges) if ((e.src.id === a.bridgeId || e.dst.id === a.bridgeId) && (e.src.id === a.target.id || e.dst.id === a.target.id)) evidence.push({ text: e.evidence, url: e.sourceUrl });
  }
  const targetName = (a.target.kind === 'person' ? g.people[a.target.id]?.name : a.target.kind === 'event' ? g.events[a.target.id]?.name : g.places[a.target.id]?.name) ?? 'them';
  const b = g.people[a.bridgeId];
  const payload: IntroPayload = {
    me: g.people[g.meId].name,
    bridge: { id: b.id, name: b.name, photoUrl: b.photoUrl },
    about: about ? { id: about.id, name: about.name, photoUrl: about.photoUrl } : null,
    target: targetName,
    evidence: evidence.slice(0, 3),
    blurb: a.blurb ?? `${g.people[g.meId].name} would love to be introduced to ${about?.name ?? targetName}.`,
  };
  const token = randomBytes(18).toString('base64url');
  await sql()`insert into intros (token, session_id, bridge_person_id, target) values (${token}, ${a.sessionId}, ${a.bridgeId}, ${sql().json({ ref: a.target, aboutId: about?.id ?? null, payload } as never)})`;
  return { token, path: `/intro/${token}`, payload };
}

export async function getIntro(token: string): Promise<IntroRecord | null> {
  const [r] = await sql()`select status, target from intros where token = ${token}`;
  return r ? { status: r.status, payload: r.target.payload, targetRef: r.target.ref } : null;
}

/** Records the bridge's answer once. A yes confirms the edges between the bridge and the person (or place/event) to be reached. */
export async function answerIntro(token: string, status: 'yes' | 'no'): Promise<{ ok: boolean; status: string; confirmed: number }> {
  const [r] = await sql()`update intros set status = ${status} where token = ${token} and status = 'open' returning bridge_person_id, target`;
  if (!r) {
    const cur = await getIntro(token);
    return { ok: false, status: cur?.status ?? 'unknown', confirmed: 0 };
  }
  let confirmed = 0;
  if (status === 'yes') {
    const other: string | null = r.target.aboutId ?? (r.target.ref.kind === 'person' ? r.target.ref.id : null);
    const rows = other
      ? await sql()`update edges set confirmed = true where (src_id = ${r.bridge_person_id} and dst_id = ${other}) or (src_id = ${other} and dst_id = ${r.bridge_person_id}) returning id`
      : await sql()`update edges set confirmed = true where src_id = ${r.bridge_person_id} and dst_id = ${r.target.ref.id} returning id`;
    confirmed = rows.length;
  }
  return { ok: true, status, confirmed };
}
