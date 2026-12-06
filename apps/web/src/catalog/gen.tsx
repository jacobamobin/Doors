'use client';
/**
 * Composable answer blocks (generative UI): stats, timeline, compare, chips, bars, callout, steps,
 * minimap. The server validates every one against the schema in @rooms/core (genui.ts) before it is
 * sent; each renderer still checks the shape it reads and renders nothing rather than something broken.
 */
import { Linked } from './mentions';
import { useState, type CSSProperties, type ReactNode } from 'react';
import type { NodeRef } from '@rooms/core';
import type { Block } from './blocks';
import { useRooms } from '@/state/store';
import { nodeName } from '@/state/graph';
import { world } from '@/world/instance';
import { Avatar } from '@/ui/Avatar';
import { MessagePreview } from './MessagePreview';
import { doorMode } from './local';
import { ANSWER_RIGHT_PX } from '@/ui/layout';

type B<T extends Block['type']> = Extract<Block, { type: T }>;
const arr = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);
const fmt = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('en-CA') : typeof v === 'string' ? v : '');
const P = (id: string): NodeRef => ({ kind: 'person', id });

/** Hovering a row with a map node pulses it; clicking flies there. */
const mapProps = (r: NodeRef | null | undefined) => (r ? { onPointerEnter: () => world()?.pulse([r]), onClick: () => world()?.flyTo(r) } : {});

export function StatsBlock({ block, slim }: { block: B<'stats'>; slim?: boolean }) {
  const items = arr<B<'stats'>['items'][number]>(block.items).slice(0, 4);
  if (items.length < 2) return null;
  return (
    <div className={`g-stats ${slim ? 'slim' : ''}`} role="list" aria-label={block.title ?? 'Key numbers'} style={{ '--n': items.length } as CSSProperties}>
      {items.map((s, i) => (
        <div key={i} className="g-stat" role="listitem" style={{ '--i': i } as CSSProperties}>
          <b className="v">{fmt(s.value)}{s.delta ? <span className="d">{s.delta}</span> : null}</b>
          <span className="l">{s.label}</span>
          {s.caption && !slim ? <small>{s.caption}</small> : null}
        </div>
      ))}
    </div>
  );
}

const dateLabel = (d: string | null | undefined) => {
  if (!d) return '';
  const t = Date.parse(d.length === 7 ? `${d}-01` : d);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString('en-CA', { month: 'short', year: 'numeric', timeZone: 'America/Toronto' });
};

export function TimelineBlock({ block, cap = 4 }: { block: B<'timeline'>; cap?: number }) {
  const [all, setAll] = useState(false);
  const items = arr<B<'timeline'>['items'][number]>(block.items).filter((x) => x && typeof x.title === 'string');
  if (!items.length) return null;
  const n = Math.max(2, cap);
  const shown = all ? items : items.slice(0, n);
  return (
    <div className="g-tl comp">
      <div className="sect">{block.title}</div>
      <ol>
        {shown.map((it, i) => {
          const body = (
            <>
              <span className="dt">{dateLabel(it.date) || 'undated'}</span>
              <span className="tx"><b title={it.title}>{it.title}</b>{it.subtitle && <small title={it.subtitle}>{it.subtitle}</small>}</span>
              {it.url && <span className="ext" aria-hidden>↗</span>}
            </>
          );
          return (
            <li key={i} style={{ '--i': i } as CSSProperties}>
              {it.url
                ? <a className="tl-row" href={it.url} target="_blank" rel="noreferrer" onPointerEnter={() => it.ref && world()?.pulse([it.ref])}>{body}</a>
                : <button className="tl-row" {...mapProps(it.ref)} disabled={!it.ref}>{body}</button>}
            </li>
          );
        })}
      </ol>
      {items.length > n && <button className="lnk lead-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${items.length - n} more`}</button>}
    </div>
  );
}

export function CompareBlock({ block }: { block: B<'compare'> }) {
  const g = useRooms((s) => s.graph);
  const rows = arr<B<'compare'>['rows'][number]>(block.rows);
  if (!rows.length || !block.left?.label || !block.right?.label) return null;
  const head = (side: B<'compare'>['left']) => {
    const p = side.ref?.kind === 'person' ? g?.people[side.ref.id] : null;
    return (
      <button className="cmp-h" {...mapProps(side.ref)} disabled={!side.ref}>
        {p ? <Avatar name={p.name} photoUrl={p.photoUrl} size={26} refNode={P(p.id)} /> : null}
        <span title={side.label}>{side.label}</span>
      </button>
    );
  };
  return (
    <div className="g-cmp comp">
      {block.title && <div className="sect">{block.title}</div>}
      <div className="cmp-grid" role="table" aria-label={block.title ?? `${block.left.label} and ${block.right.label}`}>
        <div role="row" className="cmp-row hd"><span role="columnheader" />{head(block.left)}{head(block.right)}</div>
        {rows.map((r, i) => (
          <div role="row" className="cmp-row" key={i} style={{ '--i': i } as CSSProperties}>
            <span role="rowheader" className="lb">{r.label}</span>
            <span role="cell">{r.left}</span>
            <span role="cell">{r.right}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ChipsBlock({ block }: { block: B<'chips'> }) {
  const ask = useRooms((s) => s.ask);
  const g = useRooms((s) => s.graph);
  const chips = arr<B<'chips'>['chips'][number]>(block.chips).filter((c) => c && typeof c.label === 'string' && typeof c.ask === 'string');
  if (!chips.length) return null;
  return (
    <div className="g-chips comp">
      {block.title && <div className="sect">{block.title}</div>}
      <div className="row">
        {chips.map((c, i) => {
          const p = c.ref?.kind === 'person' ? g?.people[c.ref.id] : null;
          return (
            <button key={i} className="g-chip" title={c.ask} style={{ '--i': i } as CSSProperties} onPointerEnter={() => c.ref && world()?.pulse([c.ref])} onClick={() => ask(c.ask)}>
              {p ? <Avatar name={p.name} photoUrl={p.photoUrl} size={18} /> : <i aria-hidden />}
              {c.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function BarsBlock({ block, cap = 4 }: { block: B<'bars'>; cap?: number }) {
  const items = arr<B<'bars'>['items'][number]>(block.items).filter((x) => x && typeof x.value === 'number' && x.value >= 0).slice(0, Math.max(3, cap + 2));
  if (items.length < 2) return null;
  const max = Math.max(...items.map((x) => x.value)) || 1;
  return (
    <div className="g-bars comp">
      <div className="sect">{block.title}</div>
      {items.map((it, i) => (
        <div key={i} className="bar" style={{ '--i': i } as CSSProperties} title={`${it.label}: ${fmt(it.value)}${block.unit ? ` ${block.unit}` : ''}`}>
          <span className="bl">{it.label}{it.caption ? <small>{it.caption}</small> : null}</span>
          <span className="track" aria-hidden><span className="fill" style={{ transform: `scaleX(${Math.max(0.04, it.value / max)})` }} /></span>
          <b className="bv">{fmt(it.value)}</b>
        </div>
      ))}
      {block.unit && <div className="unit">{block.unit}</div>}
    </div>
  );
}

const ICONS: Record<string, ReactNode> = {
  spark: <path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2 2M10.6 10.6l2 2M3.4 12.6l2-2M10.6 5.4l2-2" />,
  door: <><path d="M3.5 14.5v-12h7v12M1.5 14.5h13" /><path d="M8.5 8.5v.5" /></>,
  route: <><circle cx="3.5" cy="12.5" r="1.8" /><circle cx="12.5" cy="3.5" r="1.8" /><path d="M5.3 12.5h4.2a2.5 2.5 0 0 0 0-5h-3a2.5 2.5 0 0 1 0-5h4.2" /></>,
  clock: <><circle cx="8" cy="8" r="6.2" /><path d="M8 4.5V8l2.5 1.5" /></>,
  warn: <><path d="M8 2 14.5 13.5h-13z" /><path d="M8 6.5v3.2M8 11.6v.2" /></>,
  star: <path d="m8 1.8 1.9 4 4.3.5-3.2 3 .9 4.3L8 11.4l-3.9 2.2.9-4.3-3.2-3 4.3-.5z" />,
};

export function CalloutBlock({ block }: { block: B<'callout'> }) {
  if (typeof block.text !== 'string' || !block.text) return null;
  return (
    <div className={`g-call comp i-${block.icon}`} role="note">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICONS[block.icon] ?? ICONS.spark}</svg>
      <div>{block.title && <b>{block.title}</b>}<span><Linked text={block.text} /></span></div>
    </div>
  );
}

export function StepsBlock({ block, query }: { block: B<'steps'>; query: string }) {
  const g = useRooms((s) => s.graph);
  const [open, setOpen] = useState<number | null>(null);
  if (!g) return null;
  const steps = arr<B<'steps'>['steps'][number]>(block.steps).filter((s) => s && g.people[s.personId]);
  if (!steps.length) return null;
  return (
    <div className="g-steps comp">
      <div className="sect">{block.title}</div>
      <ol>
        {steps.map((s, i) => {
          const p = g.people[s.personId];
          const target: NodeRef = s.target ?? P(s.aboutId ?? s.personId);
          const isOpen = open === i;
          return (
            <li key={i} className={isOpen ? 'open' : ''} style={{ '--i': i } as CSSProperties}>
              <div className="st-line">
                <span className="n" aria-hidden>{i + 1}</span>
                <Avatar name={p.name} photoUrl={p.photoUrl} size={28} refNode={P(p.id)} onClick={() => world()?.flyTo(P(p.id))} />
                <span className="tx"><b>{p.name}</b><small title={s.action}>{s.action}</small></span>
                <button className={`btn xs ${isOpen ? '' : 'ghost'}`} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i)}>{isOpen ? 'Close' : 'Draft'}</button>
              </div>
              {isOpen && <MessagePreview toId={p.id} aboutId={s.aboutId ?? null} target={target} mode={s.aboutId || s.target ? doorMode(g, target, query) : 'hi'} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function MinimapBlock({ block }: { block: B<'minimap'> }) {
  const g = useRooms((s) => s.graph);
  const setHighlight = useRooms((s) => s.setHighlight);
  if (!g) return null;
  const refs = arr<NodeRef>(block.refs).filter((r) => r && (r.kind === 'person' ? g.people[r.id] : r.kind === 'event' ? g.events[r.id] : g.places[r.id]));
  if (!refs.length) return null;
  // the public map API: light these nodes and frame them clear of the answer column
  const show = () => { setHighlight({ nodes: refs, edges: [] }); world()?.frame(refs, ANSWER_RIGHT_PX, 'people'); };
  return (
    <div className="g-map comp">
      <button className="mm" onClick={show} onPointerEnter={() => world()?.pulse(refs)} aria-label={`Show on the map: ${block.caption}`}>
        <span className="dots" aria-hidden>
          {refs.slice(0, 7).map((r, i) => {
            const p = r.kind === 'person' ? g.people[r.id] : null;
            return p ? <Avatar key={i} name={p.name} photoUrl={p.photoUrl} size={22} /> : <i key={i} className={`k-${r.kind}`} />;
          })}
          {refs.length > 7 && <em>+{refs.length - 7}</em>}
        </span>
        <span className="cap"><b>{block.caption}</b><small>{refs.slice(0, 3).map((r) => nodeName(g, r)).join(', ')}{refs.length > 3 ? ` and ${refs.length - 3} more` : ''}</small></span>
        <span className="go" aria-hidden>Show on map</span>
      </button>
    </div>
  );
}
