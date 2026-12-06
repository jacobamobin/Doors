'use client';
import { Linked } from './mentions';
import { useEffect, useMemo, useState } from 'react';
import type { Edge, NodeRef } from '@rooms/core';
import type { DoorResponse, DoorResponseRow } from './blocks';
import { useRooms } from '@/state/store';
import { nodeName } from '@/state/graph';
import { Avatar, hostOf } from '@/ui/Avatar';
import { grabbable } from '@/ui/drag';
import { MessagePreview } from './MessagePreview';
import { pickChannel } from './draft';
import { BrandMark } from '@/ui/brands';
import { SiteLogo } from '@/ui/SiteLogo';
import { metaLine } from '@/ui/PersonMeta';
import { usePersonView } from '@/state/person';
import { More, capOf } from './cards';
import { sameFact } from '@rooms/core/src/facts';
import { EvidenceQuote, type Quoted } from '@/ui/Evidence';

const P = (id: string): NodeRef => ({ kind: 'person', id });
type Tier = 'known' | 'oneHop' | 'outside';
const TIERS: { id: Tier; label: string; hint: string }[] = [
  { id: 'known', label: 'You know them', hint: 'people in your world with a tie here' },
  { id: 'oneHop', label: 'One hop away', hint: 'a friend can introduce you' },
  { id: 'outside', label: 'Closest to the door', hint: 'public role here' },
];

export function DoorAnswer({ door, mode }: { door: DoorResponse; mode: 'in' | 'hired' }) {
  const g = useRooms((s) => s.graph);
  const target = door.target;
  const setHighlight = useRooms((s) => s.setHighlight);
  const introYes = useRooms((s) => s.introYes);
  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [more, setMore] = useState<Tier | null>(null);
  const rows = useMemo(() => {
    // rows whose people are on this map draw arcs; people the server knows who are not on the map
    // (people at a company, say) still show as rows when the server sent who they are
    const ok = (r: DoorResponseRow) => (!!g?.people[r.personId] || (!!r.person && !r.via)) && (!r.via || !!g?.people[r.via]);
    // each person once, under the closest tier they reach
    const seen = new Set<string>();
    const once = (r: DoorResponseRow) => ok(r) && !seen.has(r.personId) && !!seen.add(r.personId);
    return { known: door.known.filter(once), oneHop: door.oneHop.filter(once), outside: door.outside.filter(once) };
  }, [door, g]);
  // measured on the production build at 1440x900 after key 1 then key 2 (1 known + 3 one hop, the
  // team-up answer folded below): with one-line rows, two judges and "+N more" fit with no inner scroll
  const CAP: Record<Tier, number> = { known: capOf(rows.known.length, 3), oneHop: capOf(rows.oneHop.length, 4), outside: capOf(rows.outside.length, 2) };
  const shown = useMemo(() => ({
    known: rows.known.slice(0, more === 'known' ? 40 : CAP.known),
    oneHop: rows.oneHop.slice(0, more === 'oneHop' ? 40 : CAP.oneHop),
    outside: rows.outside.slice(0, more === 'outside' ? 40 : CAP.outside),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [rows, more]);

  // arcs: me → (via →) person → door, for every row shown (or just the focused one)
  useEffect(() => {
    if (!g || !shown) return;
    const me = P(g.meId);
    const nodes: NodeRef[] = [me, target];
    const edges: Edge[] = [];
    const edge = (a: NodeRef, b: NodeRef, text: string, url: string, kind: Edge['kind'], confirmed = false) =>
      edges.push({ id: `door${edges.length}`, src: a, dst: b, kind, evidence: text, sourceUrl: url, confidence: 1, confirmed });
    for (const t of TIERS)
      for (const r of shown[t.id]) {
        const f = open ?? focus;
        if (f && f !== r.personId) continue;
        if (!g.people[r.personId]) continue;
        const p = P(r.personId);
        nodes.push(p);
        const tie = r.evidence[0];
        if (r.via) {
          const v = P(r.via);
          nodes.push(v);
          const bridgeEv = r.evidence[r.evidence.length - 1];
          edge(me, v, `You know ${g.people[r.via]?.name.split(' ')[0]}`, bridgeEv?.sourceUrl ?? '', 'teammate', introYes.includes(r.via));
          edge(v, p, bridgeEv?.text ?? '', bridgeEv?.sourceUrl ?? '', 'teammate', introYes.includes(r.via));
        } else if (t.id === 'known') edge(me, p, tie?.text ?? '', tie?.sourceUrl ?? '', 'teammate', true);
        edge(p, target, tie?.text ?? '', tie?.sourceUrl ?? '', t.id === 'outside' ? 'role_at' : 'attended');
      }
    setHighlight({ nodes, edges });
  }, [g, shown, focus, open, target, setHighlight, introYes]);
  useEffect(() => () => setHighlight(null), [setHighlight]);

  if (!g) return null;
  const empty = !shown.known.length && !shown.oneHop.length && !shown.outside.length;
  const name = door.name ?? nodeName(g, target);
  const row = (t: Tier, r: DoorResponseRow) => {
    const onMap = !!g.people[r.personId];
    const p = g.people[r.personId] ?? r.person;
    if (!p) return null;
    const via = r.via ? g.people[r.via] : null;
    const isOpen = open === r.personId;
    const ev0 = r.evidence[0];
    // a row that names its route ("via Aathithya") does not repeat it in the evidence ("With Aathithya Ananth: built
    // X together" -> "Built X together")
    const lead = via && ev0?.text ? /^([^:]{1,60}):\s+(.+)$/.exec(ev0.text) : null;
    const ev = lead && lead[1].toLowerCase().includes(via!.name.split(' ')[0].toLowerCase()) ? { ...ev0, text: lead[2].charAt(0).toUpperCase() + lead[2].slice(1) } : ev0;
    // one line per fact: a role line that repeats the evidence with another prefix ("Judge: X" / "Headline: X") is shown once
    const roleLine = p.publicRole ?? p.role ?? p.headline?.split(' · ')[0] ?? p.school ?? null;
    // ("Judge: Senior Consultant / CGI" next to "Judge at Hack the Valley X: Senior Consultant / CGI" says it twice)
    const bare = (t: string) => t.replace(/^[^:]{1,60}:\s*/, '').trim().toLowerCase();
    const small = roleLine && ev && (sameFact(roleLine, ev.text) || (bare(roleLine).length > 3 && bare(ev.text).includes(bare(roleLine)))) ? null : roleLine;
    const to = via ? via.name.split(' ')[0] : p.name.split(' ')[0];
    return (
      <div key={r.personId} className={`drow ${focus === r.personId ? 'hl' : ''} ${isOpen ? 'open' : ''}`} onPointerEnter={() => setFocus(r.personId)} onPointerLeave={() => setFocus(null)}>
        <div className="dline">
          <Avatar name={p.name} photoUrl={p.photoUrl} size={34} refNode={onMap ? P(r.personId) : undefined} kind={t === 'known' ? 'known' : t === 'outside' ? 'outside' : undefined} onClick={() => usePersonView.getState().open(r.personId)} />
          <div className="bd">
            <div className="nm2"><button type="button" className="nmx pv-name" title={`Open ${p.name}`} onClick={() => usePersonView.getState().open(r.personId)}>{p.name}</button><small title={metaLine(p)}>{small}</small></div>
            <div className="evd">
              {via && <span className="route">{t === 'outside' ? 'best route' : 'via'} {via.name.split(' ')[0]}{introYes.includes(via.id) ? <span className="yes">Intro confirmed</span> : null}</span>}
              <span className="evt" title={ev?.text}><Linked text={ev?.text} /></span>
              {ev && <EvidenceQuote e={ev as unknown as Quoted} />}
              {ev?.sourceUrl && <a className="srci" href={ev.sourceUrl} target="_blank" rel="noreferrer" title={`Open ${hostOf(ev.sourceUrl)}`} onPointerDown={(e) => e.stopPropagation()}><SiteLogo site={hostOf(ev.sourceUrl)} host={hostOf(ev.sourceUrl)} size={12} className="srci-ic" /></a>}
            </div>
          </div>
          {(onMap || target.kind === 'company' || target.kind === 'niche') && <button className="btn xs draft" onClick={() => setOpen(isOpen ? null : r.personId)} aria-label={`Draft a message to ${to}`} title={`Draft a message to ${to}`}>
            {isOpen ? 'Close' : <><BrandMark site={pickChannel(via ?? p, via ? 'in' : 'hi')} size={12} />Draft</>}
          </button>}
        </div>
        {isOpen && <MessagePreview toId={via ? via.id : r.personId} aboutId={via ? r.personId : null} target={target} mode={mode} person={via ? undefined : p} />}
      </div>
    );
  };
  return (
    <div className="c-door comp">
      {empty ? (
        <div className="sub" style={{ padding: 6 }}>{door.researching ? <><span className="dot live" style={{ marginRight: 8 }} />Researching who runs {name} and who works there. People will appear on the map as they are found.</> : `No path to ${name} yet.`}</div>
      ) : (
        open && TIERS.some((t) => shown[t.id].some((r) => r.personId === open)) ? (
          // drafting: just that route, so the message fits without scrolling
          <>
            <button className="more back" onClick={() => setOpen(null)}>← All routes to {name}</button>
            {TIERS.map((t) => shown[t.id].filter((r) => r.personId === open).map((r) => row(t.id, r)))}
          </>
        ) : TIERS.map((t) =>
          shown[t.id].length ? (
            <div key={t.id} className={`tier t-${t.id}`}>
              <div className="th" title={t.hint}><i />{t.label}<span className="th-n tnum">{rows[t.id].length}</span>
              </div>
              {shown[t.id].map((r) => row(t.id, r))}
              {rows[t.id].length > CAP[t.id] && <More n={Math.min(40, rows[t.id].length) - CAP[t.id]} open={more === t.id} onClick={() => setMore(more === t.id ? null : t.id)} />}
            </div>
          ) : null,
        )
      )}
      {!empty && door.researching && <div className="sub" style={{ padding: '8px 6px 2px' }}><span className="dot live" style={{ marginRight: 8 }} />Still researching {name}. More may appear.</div>}
    </div>
  );
}

export { grabbable };
