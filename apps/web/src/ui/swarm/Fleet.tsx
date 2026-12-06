'use client';
/**
 * The agents of the live run, in the agents view: every agent as one quiet row (who or what it is on, and what it
 * is doing now in plain words), and beside them the latest things any agent did. Clicking an agent opens its
 * whole chain of work (AgentSheet). Nothing shows on hover. Everything comes from the session's agent events.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import type { Swarm } from './data';
import { createFleetBuilder, eventsFromLaneLines, eventsFromSwarm, fleetFromEvents, type Fleet, type FleetBuilder, type FleetAgent } from './fleet-data';
import { countUntil, mockRun, type MockRun } from './fleet-mock';
import { photoIndex } from './cloud-nodes';
import { useImg } from '../useImg';
import { portraitSrc } from '@/world/atlas';
import { SiteLogo } from '../SiteLogo';
import { AgentSheet, subjectOf } from './AgentSheet';
import { siteOfHost, stepWords } from './words';

const mockOn = () => typeof window !== 'undefined' && /[?&]fleet=mock\b/.test(window.location.search);
let mock: { run: MockRun; b: FleetBuilder; n: number } | null = null;
// one builder for the session's stream, shared by the agents view and the dock; the stream only appends
let live: { first: unknown; b: FleetBuilder } | null = null;

function fromStream(evs: readonly unknown[]): FleetBuilder {
  if (!live || live.first !== evs[0] || live.b.read > evs.length) live = { first: evs[0], b: createFleetBuilder() };
  if (live.b.read < evs.length) live.b.add(evs);
  return live.b;
}

/** The fleet for this session, or null when the run reports no lanes. `?fleet=mock` stands in a mock run. */
export function useFleet(swarm: Swarm | null): Fleet | null {
  const evs = useRooms((s) => s.agentEvents);
  const isMock = useMemo(mockOn, []);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isMock) return;
    const id = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [isMock]);
  return useMemo(() => {
    if (isMock) {
      mock ??= { run: mockRun(Date.now()), b: createFleetBuilder(), n: 0 };
      mock.b.add(mock.run.events, mock.b.read, countUntil(mock.run, Date.now()));
      const f = mock.b.snapshot({ width: mock.run.width, endsAt: mock.run.endsAt });
      return f ? (f.mock ? f : Object.assign(f, { mock: true })) : null;
    }
    const opts = { width: swarm?.run?.width ?? null, endsAt: swarm?.run?.endsAt ?? null };
    // core's shape: /swarm's GPU agent rows carry each lane's goal and tool calls (polled while the run goes)
    const rows = swarm?.agents.filter((a) => a.slot != null && a.steps !== undefined) ?? [];
    if (rows.length) return fleetFromEvents(eventsFromSwarm(rows), opts);
    // lane fields on the stream's events, else core's stream lines ("Lane 12: search_web …")
    const direct = fromStream(evs).snapshot(opts);
    if (direct) return direct;
    return fleetFromEvents(eventsFromLaneLines(evs), opts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMock, tick, evs, swarm?.agents, swarm?.run?.width, swarm?.run?.endsAt]);
}

export const fleetLive = (f: Fleet | null, now = Date.now()) => !!f && (f.totals.active > 0 || (f.endsAt != null && f.endsAt > now));
export const fmtLeft = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

const isLive = (a: FleetAgent) => a.state !== 'idle' && a.state !== 'done' && a.state !== 'failed' && a.state !== 'recalled';
/** what an agent is doing now, in plain words */
export function agentLine(a: FleetAgent): string {
  if (isLive(a)) return a.last ? stepWords(a.last) : 'Planning the next step';
  if (a.state === 'idle') return 'Waiting for a lead';
  const found = a.findings > 0 ? ` · ${a.findings} ${a.findings === 1 ? 'finding' : 'findings'}` : '';
  // an agent that ended on an error after saving findings did not fail at its job: it stopped
  return `${a.state === 'failed' ? (a.findings > 0 ? 'Stopped' : 'Could not finish') : a.state === 'recalled' ? 'Fetched' : 'Done'}${found}`;
}

type CellProps = { a: FleetAgent; sig: string; on: boolean; photo: string | null; onPick: (s: number) => void };
/** what a row shows, so a rebuilt snapshot re-renders only the rows that changed */
const cellSig = (a: FleetAgent) => `${a.state}|${a.cur?.goal ?? ''}|${a.last ? `${a.last.seq}:${a.last.status}:${a.last.callId ?? ''}` : ''}|${a.steps}|${a.findings}`;
const Cell = memo(function Cell({ a, on, photo, onPick }: CellProps) {
  const live = isLive(a);
  const subject = subjectOf(a.cur?.goal);
  const face = useImg(photo ? portraitSrc(photo, 96) : null);
  const host = a.last?.host ?? null;
  const line = agentLine(a);
  return (
    <li>
      <button type="button" className={`agv-cell ${live ? 'live' : a.state === 'idle' ? 'idle' : 'rest'} ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => onPick(a.slot)} aria-label={`Agent ${a.slot}: ${subject.name || 'no subject yet'}. ${line}. Open everything it did`}>
        {face ? <span className="agv-av"><img src={face} alt="" /></span>
          : host ? <SiteLogo site={siteOfHost(host) ?? host} host={host} size={18} className="agv-av plate" />
          : <span className="agv-av num tnum">{a.slot}</span>}
        <span className="agv-tx"><b>{subject.name || `Agent ${a.slot}`}</b><span>{line}</span></span>
      </button>
    </li>
  );
}, (p, n) => p.sig === n.sig && p.on === n.on && p.photo === n.photo && p.onPick === n.onPick);

export const Glyph = ({ d }: { d: string }) => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
export const SEARCH = 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.6 10.6 14 14';
export const CHECK = 'M3.5 8.5 6.5 11.5 12.5 4.5';

/** The newest things any agent did, turned over at a pace that can be read. Clicking a line opens that agent. */
function Activity({ fleet, onPick }: { fleet: Fleet; onPick: (s: number) => void }) {
  const latest = useRef(fleet);
  latest.current = fleet;
  const [shown, setShown] = useState(fleet);
  useEffect(() => { const id = setInterval(() => setShown(latest.current), 1400); return () => clearInterval(id); }, []);
  return (
    <aside className="agv-log" aria-label="Latest activity">
      <h3>Latest</h3>
      <ol>
        {shown.ticker.slice(0, 18).map((x) => {
          const host = x.finding?.host ?? x.step?.host ?? null;
          const text = x.finding ? x.finding.claim : x.step ? stepWords(x.step) : x.text;
          return (
            <li key={x.key}>
              <button type="button" className="agv-ev" onClick={() => onPick(x.slot)} aria-label={`Agent ${x.slot}: ${text}. Open everything it did`}>
                {host ? <SiteLogo site={siteOfHost(host) ?? host} host={host} size={14} className="agv-ic" /> : <span className="agv-ic" aria-hidden><Glyph d={x.tool === 'search' ? SEARCH : CHECK} /></span>}
                <span className="agv-ev-t">{text}</span>
                <span className="agv-ev-m tnum">{x.finding ? (x.finding.verified ? 'Verified' : 'Saved') : `Agent ${x.slot}`}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {shown.ticker.length === 0 && <p className="agv-quiet">What the agents do appears here</p>}
    </aside>
  );
}

/** The agents view's body: every agent as a row, the latest activity beside them, and the sheet for the agent picked. */
export function FleetBoard({ fleet }: { fleet: Fleet }) {
  const [pin, setPin] = useState<number | null>(null);
  const graph = useRooms((s) => s.graph);
  const photos = useMemo(() => photoIndex(graph), [graph]);
  const pick = useCallback((s: number) => setPin((p) => (p === s ? null : s)), []);
  const close = useCallback(() => setPin(null), []);
  const sel = pin != null ? fleet.agents.find((a) => a.slot === pin) ?? null : null;
  return (
    <div className="agv-body">
      <div className="agv-list">
        <ol className="agv-grid">
          {fleet.agents.map((a) => {
            const who = subjectOf(a.cur?.goal).person;
            return <Cell key={a.slot} a={a} sig={cellSig(a)} on={pin === a.slot} photo={who ? photos.get(who.toLowerCase()) ?? null : null} onPick={pick} />;
          })}
        </ol>
      </div>
      <Activity fleet={fleet} onPick={pick} />
      {sel && <AgentSheet a={sel} onClose={close} />}
    </div>
  );
}
