'use client';
/** The companion's doors (`doors` block): what you can open right now, each with its evidence, its route and one action. */
import type { CSSProperties, ReactNode } from 'react';
import type { Block } from './blocks';
import type { NodeRef } from '@rooms/core';
import { useRooms } from '@/state/store';
import { world } from '@/world/instance';
import './companion.css';

type D = Extract<Block, { type: 'doors' }>['doors'][number];
const TIER: Record<D['tier'], string> = { known: 'You know them', oneHop: 'One hop', outside: 'Outside', met: 'You met' };
const onMap = (r: D['ref']): r is NodeRef => r.kind === 'person' || r.kind === 'event' || r.kind === 'place';

const ICON: Record<D['kind'], ReactNode> = {
  event: <><rect x="2.5" y="3.5" width="11" height="10" rx="2" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></>,
  person: <><circle cx="8" cy="5.5" r="2.6" /><path d="M3 14c.6-2.8 2.6-4.2 5-4.2s4.4 1.4 5 4.2" /></>,
  company: <><path d="M2.5 14V4.5l5-2v11.5M7.5 6.5h6V14M1.5 14h13" /><path d="M4.5 6.5v.01M4.5 9v.01M10 9v.01M10 11.5v.01" /></>,
  niche: <path d="m8 1.8 1.9 4 4.3.5-3.2 3 .9 4.3L8 11.4l-3.9 2.2.9-4.3-3.2-3 4.3-.5z" />,
  pass: <><circle cx="5.5" cy="8" r="3" /><circle cx="10.5" cy="8" r="3" /></>,
};

export function DoorsBlock({ block }: { block: Extract<Block, { type: 'doors' }> }) {
  const ask = useRooms((s) => s.ask);
  const doors = (Array.isArray(block.doors) ? block.doors : []).filter((d) => d && typeof d.title === 'string' && typeof d.ask === 'string');
  if (!doors.length) return null;
  return (
    <ol className="cp-doors comp" aria-label="Doors you can open">
      {doors.map((d, i) => {
        const r = d.ref;
        return (
          <li key={d.id} className={`cp-door t-${d.tier}`} style={{ '--i': i } as CSSProperties} onPointerEnter={() => onMap(r) && world()?.pulse([r])}>
            <span className="cp-ic" aria-hidden><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{ICON[d.kind] ?? ICON.event}</svg></span>
            <div className="cp-bd">
              <div className="cp-t">
                <b title={d.title}>{d.title}</b>
                {d.when && <span className="cp-when">{d.when}</span>}
                {d.sample && <span className="cp-tag">sample</span>}
              </div>
              <p className="cp-why">{d.why}</p>
              <div className="cp-meta">
                <span className={`cp-tier t-${d.tier}`}><i />{TIER[d.tier]}</span>
                {d.via && <span className="cp-via">via {d.via.name.split(' ')[0]}</span>}
              </div>
            </div>
            <button className="btn xs cp-go" onClick={() => ask(d.ask)} title={d.ask}>{d.action}</button>
          </li>
        );
      })}
    </ol>
  );
}
