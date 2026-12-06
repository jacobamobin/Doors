'use client';
/**
 * The companion while the world builds: "Building your world", a few counts, one plain line for what is being
 * read now, the sites read with what was read there, and the faces of the people found. Every number comes from
 * counts.ts through useRun, the same as every other screen; a count that is zero or absent is left out.
 */
import { useMemo } from 'react';
import { useRooms } from '@/state/store';
import { Counter } from '../Panels';
import { LogoTile, Faces, TileRow } from '../ring';
import type { Swarm } from './data';
import { ownPages } from './counts';
import { useRun } from './useRun';
import { rowTitle } from './words';
import './agents.css';

const lower = (s: string) => (/^[A-Z][a-z]/.test(s) && /^(A|An|The)\s/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

export function BuildPanel({ swarm, onSkip, leaving = false, title = 'Building your world' }: { swarm: Swarm | null; onSkip?: () => void; leaving?: boolean; title?: string }) {
  const graph = useRooms((s) => s.graph);
  const { counts, sites } = useRun(swarm);

  // a count is shown once it is above zero, never as a 0
  const chips = ([['agents', counts.agents ?? 0], ['pages read', counts.pages], ['people found', counts.people ?? 0], [counts.events === 1 ? 'event' : 'events', counts.events ?? 0]] as [string, number][]).filter(([, v]) => v > 0);

  // one line: the newest page being read for you, in words ("Reading Kaitlyn Chit's Devpost"), never a raw line or a url
  const line = useMemo(() => {
    const live = ownPages(swarm?.agents ?? []).reverse().find((a) => a.status === 'running' || a.status === 'extracting');
    if (!live) return null;
    const t = rowTitle(live);
    return t === 'A page' ? null : `Reading ${lower(t)}`;
  }, [swarm?.agents]);

  const working = counts.working ?? 0;
  // the people found so far, as their faces
  const found = useMemo(() => (graph ? Object.values(graph.people).filter((q) => q.id !== graph.meId && q.photoUrl) : []), [graph]);

  let i = 0;
  const st = () => ({ ['--i' as string]: i++ });
  return (
    <div className={`bp ${leaving ? 'leaving' : ''}`}>
      <h2 className="bp-t" style={st()}>{title}</h2>
      {chips.length > 0 && (
        <dl className="rc" style={st()} aria-label="This run so far">
          {chips.map(([k, v]) => <div key={k}><dd className="tnum"><Counter value={v} /></dd><dt>{k}</dt></div>)}
        </dl>
      )}
      <p className="bp-now" style={st()} role="status">{line ?? <span className="bp-quiet">{working > 0 ? `${working} agents reading` : 'Waiting for pages'}</span>}</p>

      {sites.length > 0 && (
        <TileRow label="The sites read" style={st()}>
          {sites.slice(0, 10).map((s, k) => <LogoTile key={s.site} site={s.site} host={s.host} n={s.n > 0 ? s.n : null} unit={s.n === 1 ? s.unit.slice(0, -1) : s.unit} word={s.live > 0 ? 'Reading' : null} i={k} />)}
        </TileRow>
      )}
      {found.length > 0 && <div className="bp-found" style={st()}><Faces people={found} total={counts.people} size={28} max={9} /></div>}
      {onSkip && <button type="button" className="bp-skip" style={st()} onClick={onSkip}>Skip ahead</button>}
    </div>
  );
}
