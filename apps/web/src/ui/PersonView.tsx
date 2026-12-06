'use client';
/**
 * A person's page in the companion: who they are, how you connect and the one thing to do about it, then
 * their socials, work and school, projects (with teammates you can walk to), events, the people they work
 * with, what you share, and the pages it all came from. Data: GET /api/sessions/:id/people/:personId
 * (re-read while agents are still researching them, and when the swarm's revision moves). With the fixture,
 * the same shape is drawn from the graph.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Graph, PersonDetail } from '@rooms/core';
import { useRooms } from '@/state/store';
import { usePersonView } from '@/state/person';
import { connectionsOf, knows, otherEnd, sharedEvents, type Index } from '@/state/graph';
import { isFixture } from '@/state/api';
import { useLatestSwarm } from './swarm/data';
import { Avatar } from './Avatar';

const TIER: Record<PersonDetail['toViewer']['tier'], string> = { self: 'You', known: 'You know', oneHop: 'One hop', outside: 'Outside' };
const ROLE: Record<PersonDetail['events'][number]['role'], string> = { attended: 'Attended', organised: 'Organised', judged: 'Judged', spoke: 'Spoke', mentored: 'Mentored', won: 'Won' };
const SOCIAL: Record<PersonDetail['socials'][number]['kind'], string> = { devpost: 'Devpost', github: 'GitHub', linkedin: 'LinkedIn', site: 'Website', x: 'X', other: 'Link' };
const year = (d: string | null) => (d ? new Date(d).getFullYear() : null);
const span = (a: string | null, b: string | null) => { const x = year(a), y = year(b); return x && y ? (x === y ? `${x}` : `${x}–${y}`) : x ? `${x}–` : y ? `–${y}` : ''; };
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const first = (n: string) => n.split(/\s+/)[0];

/** The fixture has no endpoint: the same shape from the graph (only what the graph knows). */
function fromGraph(g: Graph, id: string, ix: Index | null): PersonDetail | null {
  const p = g.people[id];
  if (!p) return null;
  const r = { kind: 'person' as const, id };
  const edges = connectionsOf(g, r);
  const mates = new Map<string, number>();
  const events: PersonDetail['events'] = [];
  for (const e of edges) {
    const o = otherEnd(e, r);
    if (o.kind === 'person' && e.kind === 'teammate') mates.set(o.id, (mates.get(o.id) ?? 0) + 1);
    if (o.kind === 'event' && g.events[o.id] && !events.some((x) => x.id === o.id)) { const ev = g.events[o.id]; events.push({ id: ev.id, name: ev.name, date: ev.startsAt, place: null, role: 'attended', url: ev.url, sourceId: null }); }
  }
  const toMe = edges.filter((e) => otherEnd(e, r).id === g.meId);
  // as the briefing reads it: you know them (a tie or a room together), or one of their teammates is someone you know
  const known = ix ? knows(g, ix) : new Set<string>();
  const shared = ix ? sharedEvents(g, ix, g.meId, id) : [];
  const via = [...mates.keys()].filter((m) => m !== g.meId && known.has(m)).map((m) => ({ id: m, name: g.people[m]?.name ?? 'Someone', photo: g.people[m]?.photoUrl ?? null }));
  const tier = id === g.meId ? 'self' : toMe.length || known.has(id) ? 'known' : via.length ? 'oneHop' : 'outside';
  const evidence = toMe.length ? toMe.map((e) => ({ text: e.evidence, sourceId: null })) : shared.length ? [{ text: `You were both at ${g.events[shared[0]]?.name ?? 'the same event'}.`, sourceId: null }] : via.length ? [{ text: `${via[0].name.split(' ')[0]} built with them.`, sourceId: null }] : [];
  const socials: PersonDetail['socials'] = [];
  if (p.devpost) socials.push({ kind: 'devpost', url: p.devpost.startsWith('http') ? p.devpost : `https://devpost.com/${p.devpost}`, handle: p.devpost, sourceId: null });
  if (p.github) socials.push({ kind: 'github', url: p.github.startsWith('http') ? p.github : `https://github.com/${p.github}`, handle: p.github, sourceId: null });
  if (p.site) socials.push({ kind: 'site', url: p.site, handle: null, sourceId: null });
  const urls = [...new Set(edges.map((e) => e.sourceUrl).filter(Boolean))];
  return {
    person: { id, name: p.name, photo: p.photoUrl, headline: p.headline, location: null, sample: false, tags: [] },
    socials, roles: [], schools: [], projects: [], events,
    people: [...mates].map(([mid, n]) => ({ id: mid, name: g.people[mid]?.name ?? 'Someone', photo: g.people[mid]?.photoUrl ?? null, shared: n, projects: n, events: 0 })).filter((x) => x.id !== g.meId),
    toViewer: { tier, via: tier === 'oneHop' ? via : [], evidence, sharedEvents: shared.map((eid) => ({ id: eid, name: g.events[eid]?.name ?? '', date: g.events[eid]?.startsAt ?? null })), mutualPeople: tier === 'known' ? via : [] },
    sources: urls.map((u, i) => ({ id: String(i), url: u, domain: host(u), title: null, readBy: 'parser', recalled: false })),
    freshness: { lastResearchedAt: null, agentRunsQueued: 0, agentRunsDone: 0, requested: false },
    revision: 0,
  } as PersonDetail;
}

function usePerson(id: string | null) {
  const sessionId = useRooms((s) => s.sessionId);
  const graph = useRooms((s) => s.graph);
  const revision = useLatestSwarm()?.revision ?? null;
  const [d, setD] = useState<PersonDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { setD(null); setErr(null); }, [id]);
  useEffect(() => {
    if (!id) return;
    if (isFixture() || !sessionId) { const g = useRooms.getState().graph; setD(g ? fromGraph(g, id, useRooms.getState().index) : null); if (!g?.people[id]) setErr('Not in this world yet.'); return; }
    let stop = false;
    fetch(`/api/sessions/${sessionId}/people/${id}`).then(async (r) => {
      if (stop) return;
      if (!r.ok) { const g = useRooms.getState().graph; const f = g ? fromGraph(g, id, useRooms.getState().index) : null; if (f) setD(f); else setErr(r.status === 404 ? 'This person is not in Doors.' : 'Could not load this person. Try again.'); return; }
      setD(await r.json());
    }).catch(() => { if (!stop) setErr('Could not reach Doors.'); });
    return () => { stop = true; };
  }, [id, sessionId, revision, tick, graph]);
  // still being researched: look again every few seconds
  const busy = !!d && (d.freshness.requested || d.freshness.agentRunsQueued > d.freshness.agentRunsDone);
  useEffect(() => { if (!busy) return; const t = setTimeout(() => setTick((n) => n + 1), 3000); return () => clearTimeout(t); }, [busy, d]);
  return { d, err, busy };
}

function Face({ id, name, photo, sub }: { id: string; name: string; photo: string | null; sub?: string }) {
  const open = usePersonView((s) => s.open);
  return (
    <button type="button" className="pv-face" onClick={() => open(id)} title={`Open ${name}`}>
      <Avatar name={name} photoUrl={photo} size={34} />
      <span className="pv-fn">{first(name)}</span>
      {sub && <span className="pv-fs">{sub}</span>}
    </button>
  );
}

function Sect({ title, children, show = true }: { title: string; children: React.ReactNode; show?: boolean }) {
  if (!show) return null;
  return <section className="pv-sec"><h3>{title}</h3>{children}</section>;
}

/** The companion's person page. */
export function PersonView() {
  const id = usePersonView((s) => s.id);
  const trail = usePersonView((s) => s.trail);
  const back = usePersonView((s) => s.back);
  const open = usePersonView((s) => s.open);
  const fromDoor = usePersonView((s) => s.action);
  const ask = useRooms((s) => s.ask);
  const graph = useRooms((s) => s.graph);
  const { d, err, busy } = usePerson(id);
  const srcOf = useMemo(() => new Map((d?.sources ?? []).map((s) => [s.id, s])), [d]);
  if (!id) return null;
  const name = d?.person.name ?? graph?.people[id]?.name ?? '';
  const tv = d?.toViewer;
  const via = tv?.via[0];
  const action = fromDoor ? { label: fromDoor.label, q: fromDoor.ask }
    : !tv || tv.tier === 'self' ? null
    : tv.tier === 'known' ? { label: 'Draft a message', q: `Draft a message to ${name}` }
    : tv.tier === 'oneHop' && via ? { label: `Ask ${first(via.name)} for the intro`, q: `How do I get introduced to ${name}?` }
    : { label: 'Find a way in', q: `How can I reach ${name}?` };
  const sharedProjects = d ? d.projects.filter((p) => graph && p.teammates.some((t) => t.id === graph.meId)) : [];
  return (
    <div className="pv" key={id}>
      {!d && !err && <div className="pv-wait"><div className="skel" style={{ width: 64, height: 64, borderRadius: '50%' }} /><div className="skel" style={{ width: '60%', height: 16 }} /><div className="skel" style={{ width: '80%', height: 12 }} /></div>}
      {err && !d && <p className="pv-err">{err}</p>}
      {d && (
        <>
          <header className="pv-hd">
            <Avatar name={d.person.name} photoUrl={d.person.photo} size={64} kind={tv?.tier === 'known' ? 'known' : tv?.tier === 'outside' ? 'outside' : undefined} />
            <div className="pv-id">
              <h2>{d.person.name}{d.person.sample && <span className="sp-tag">sample</span>}</h2>
              {d.person.headline && <p className="pv-head">{d.person.headline}</p>}
              {d.person.location && <p className="pv-loc">{d.person.location}</p>}
            </div>
          </header>
          {tv && tv.tier !== 'self' && (
            <div className={`pv-conn t-${tv.tier}`}>
              <div className="pv-conn-top">
                <span className="pv-tier">{TIER[tv.tier]}</span>
                {tv.via.length > 0 && <span className="pv-via">via {tv.via.slice(0, 2).map((v, i) => <span key={v.id}>{i > 0 && ', '}<button type="button" className="pv-link" onClick={() => open(v.id)}>{first(v.name)}</button></span>)}</span>}
              </div>
              {tv.evidence[0] && <p className="pv-ev">{tv.evidence[0].text}</p>}
              {action && <button type="button" className="btn primary pv-act" onClick={() => ask(action.q)}>{action.label}</button>}
            </div>
          )}
          {busy && <p className="pv-live"><i className="dot live" />Agents reading about {first(d.person.name)}…</p>}

          <Sect title="Socials" show={d.socials.length > 0}>
            <div className="pv-chips">
              {d.socials.map((s) => <a key={s.url} className="pv-chip" href={s.url} target="_blank" rel="noreferrer"><b>{SOCIAL[s.kind]}</b>{s.handle && <span>{s.handle}</span>}<Ext /></a>)}
            </div>
          </Sect>

          <Sect title="Work and school" show={d.roles.length + d.schools.length > 0}>
            <ul className="pv-list">
              {d.roles.map((r, i) => <li key={`r${i}`}><b>{r.title ? `${r.title}, ` : ''}{r.company}</b><span>{span(r.start, r.end)}</span></li>)}
              {d.schools.map((s, i) => <li key={`s${i}`}><b>{s.school}</b><span>{span(s.start, s.end)}</span></li>)}
            </ul>
          </Sect>

          <Sect title="Projects" show={d.projects.length > 0}>
            <ul className="pv-projects">
              {d.projects.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <div className="pv-pt"><a href={p.url} target="_blank" rel="noreferrer"><b>{p.name}</b><Ext /></a>{p.prizes.length > 0 && <span className="pv-prize">{p.prizes[0]}</span>}</div>
                  {(p.tagline || p.event) && <p>{p.tagline}{p.tagline && p.event ? ' · ' : ''}{p.event?.name}</p>}
                  {p.teammates.length > 0 && <div className="pv-faces sm">{p.teammates.filter((t) => t.id !== id).slice(0, 6).map((t) => <Face key={t.id} id={t.id} name={t.name} photo={t.photo} />)}</div>}
                </li>
              ))}
            </ul>
          </Sect>

          <Sect title="Events" show={d.events.length > 0}>
            <ul className="pv-list">
              {d.events.slice(0, 10).map((e) => <li key={e.id}><a href={e.url} target="_blank" rel="noreferrer"><b>{e.name}</b></a><span>{ROLE[e.role]}{e.date ? ` · ${year(e.date)}` : ''}</span></li>)}
            </ul>
          </Sect>

          <Sect title="People they work with" show={d.people.length > 0}>
            <div className="pv-faces">{d.people.slice(0, 12).map((p) => <Face key={p.id} id={p.id} name={p.name} photo={p.photo} sub={p.projects ? `${p.projects} project${p.projects === 1 ? '' : 's'}` : undefined} />)}</div>
          </Sect>

          <Sect title="What you share" show={!!tv && tv.tier !== 'self' && (tv.sharedEvents.length + tv.mutualPeople.length + sharedProjects.length > 0)}>
            <ul className="pv-list">
              {sharedProjects.map((p) => <li key={p.id}><b>Built {p.name} together</b><span>{p.event?.name ?? ''}</span></li>)}
              {tv?.sharedEvents.map((e) => <li key={e.id}><b>Both at {e.name}</b><span>{e.date ? year(e.date) : ''}</span></li>)}
            </ul>
            {tv && tv.mutualPeople.length > 0 && <p className="pv-mut">You both know {tv.mutualPeople.slice(0, 4).map((m, i) => <span key={m.id}>{i > 0 && ', '}<button type="button" className="pv-link" onClick={() => open(m.id)}>{first(m.name)}</button></span>)}{tv.mutualPeople.length > 4 ? ` and ${tv.mutualPeople.length - 4} more` : ''}</p>}
          </Sect>

          <Sect title="Sources" show={d.sources.length > 0}>
            <div className="pv-src">
              {d.sources.slice(0, 12).map((s) => (
                <a key={s.id} href={s.url} target="_blank" rel="noreferrer" className="pv-s" title={s.title ?? s.url}>
                  <span className="dchip light"><i>{(s.domain ?? host(s.url)).charAt(0).toUpperCase()}</i><span>{s.domain ?? host(s.url)}</span></span>
                  {s.recalled ? <em className="sw-mem">memory</em> : s.readBy === 'qwen-telus' ? <span className="pv-gpu">read by an agent on TELUS GPUs</span> : null}
                </a>
              ))}
            </div>
            {srcOf.size > 12 && <p className="pv-more">and {srcOf.size - 12} more pages</p>}
          </Sect>
          {trail.length > 0 && <button type="button" className="pv-backline" onClick={back}>Back to {first(graph?.people[trail[trail.length - 1]]?.name ?? 'the last person')}</button>}
        </>
      )}
    </div>
  );
}

function Ext() {
  return <svg className="pv-ext" width="10" height="10" viewBox="0 0 10 10" aria-label="opens in a new tab"><path d="M4 2h4v4M8 2 3.5 6.5" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" /></svg>;
}
