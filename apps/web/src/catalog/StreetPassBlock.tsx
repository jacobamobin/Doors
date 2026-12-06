'use client';
/** Renderer for the `passes` block (StreetPass answers): one row per pass (where, when, how long), and an optional short follow-up. */
import { useState } from 'react';
import type { Block } from './blocks';
import { PassFace, PassRow } from '@/ui/StreetPass';
import { More, capOf } from './cards';

/** A pass from today shows its time only (the row stays one line). */
const torontoDay = (t: string | number) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const isToday = (iso: string | null | undefined) => !!iso && torontoDay(iso) === torontoDay(Date.now());

export function PassesBlock({ block, cap: cap0 = 6 }: { block: Extract<Block, { type: 'passes' }>; cap?: number }) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const cap = capOf(block.passes.length, cap0);
  const shown = all ? block.passes : block.passes.slice(0, cap);
  const f = block.followUp;
  return (
    <div className="comp c-passes">
      {block.passes.length > 1 && <div className="sp-strip sp-faces">{block.passes.slice(0, 8).map((p) => <PassFace key={`f${p.personId}${p.firstAt}`} p={p} size={38} />)}</div>}
      {block.title && <div className="sect" style={{ marginTop: 6 }}>{block.title}</div>}
      {shown.map((p) => <PassRow key={`${p.personId}${p.firstAt}`} p={p} withDay={!isToday(p.firstAt)} />)}
      {block.passes.length > cap && <More n={block.passes.length - cap} open={all} onClick={() => setAll(!all)} />}
      {f && (
        <div className="sp-follow">
          {f.subject && <div className="kicker">Subject: {f.subject}</div>}
          <p>{f.body}</p>
          <button className="btn xs" onClick={async () => { try { await navigator.clipboard.writeText(f.body); } catch { /* blocked */ } setCopied(true); setTimeout(() => setCopied(false), 1600); }}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      )}
    </div>
  );
}
