'use client';
import { useMemo, useState } from 'react';
import type { Graph, NodeRef } from '@rooms/core';
import { useRooms } from '@/state/store';
import { eventTime, nodeName } from '@/state/graph';
import { Avatar } from './Avatar';
import { hereNowEvent } from './HereNow';

const short = (s: string, n = 28) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** Three starting questions drawn from this person's own graph, never from a fixed script. */
function suggestFrom(g: Graph | null): string[] {
  if (!g) return [];
  const out: string[] = [];
  const now = Date.now();
  const evs = Object.values(g.events).map((e) => ({ e, t: eventTime(g, e.id) }));
  // where they are right now comes first; else their most recent hackathon
  const here = hereNowEvent(g);
  const hack = here ? { e: g.events[here] } : evs.filter(({ e, t }) => e.kind === 'hackathon' && t <= now + 864e5).sort((a, b) => b.t - a.t)[0];
  if (hack) out.push(`Who should I team with at ${short(hack.e.name)}?`);
  // a door: the place with the most public ties (people who work there or hold a role)
  const ties = new Map<string, number>();
  for (const ed of g.edges) if ((ed.kind === 'works_at' || ed.kind === 'role_at') && ed.dst.kind === 'place') ties.set(ed.dst.id, (ties.get(ed.dst.id) ?? 0) + 1);
  const door = [...ties].sort((a, b) => b[1] - a[1])[0];
  if (door && g.places[door[0]]) {
    const pl = g.places[door[0]];
    out.push(/company|office|startup|employer/i.test(pl.kind) ? `Who can get me hired at ${short(pl.name)}?` : `Who can get me into ${short(pl.name)}?`);
  }
  if (evs.some(({ t }) => t > now)) out.push("What's coming up?");
  else if (out.length < 3) out.push('Who have I built the most with?');
  return out.slice(0, 3);
}

export function AskBar() {
  const phase = useRooms((s) => s.phase);
  const chips = useRooms((s) => s.chips);
  const graph = useRooms((s) => s.graph);
  const empty = useRooms((s) => s.pickedEmpty);
  const removeChip = useRooms((s) => s.removeChip);
  const ask = useRooms((s) => s.ask);
  const readyAt = useRooms((s) => s.readyAt);
  const [text, setText] = useState('');
  const view = useRooms((s) => s.view);
  const setFilter = useRooms((s) => s.setFilter);
  const show = phase === 'building' || phase === 'ready';
  const name = (n: NodeRef) => (graph ? nodeName(graph, n) : '');
  const first = (n: NodeRef) => name(n).split(' ')[0];
  const people = chips.filter((c) => c.kind === 'person');
  const placeholder = empty
    ? 'Paste a Luma link to add your first event'
    : chips.length === 0
      ? 'Ask about people, rooms or paths, or paste an event link'
      : people.length === 2 && chips.length === 2
        ? `How do ${first(people[0])} and ${first(people[1])} connect?`
        : chips.length === 1
          ? chips[0].kind === 'place' ? `Who can get me into ${name(chips[0])}?` : `Ask about ${chips[0].kind === 'person' ? first(chips[0]) : name(chips[0])}`
          : 'Ask about these';
  const answered = useRooms((s) => s.answers.length > 0);
  const starters = useMemo(() => suggestFrom(graph), [graph]);
  const suggestions = empty || view === 'network' || answered
    ? []
    : chips.length
      ? []
      : starters;
  const submit = (q?: string) => {
    const query = (q ?? text).trim() || (chips.length ? placeholder : '');
    if (!query) return;
    ask(query);
    setText('');
  };
  return (
    <div className={`askwrap reveal ${show ? '' : 'off'} ${answered ? 'aside' : ''}`}>
      {phase === 'ready' && suggestions.length > 0 && (
        <div className="sugg" key={readyAt ?? 0}>
          {suggestions.map((s, i) => (
            <button key={s} className={`sg glass ${i === 0 ? 'glow' : ''}`} style={{ animationDelay: `${i * 80}ms` }} onClick={() => submit(s)}>{s}</button>
          ))}
        </div>
      )}
      <form className={`ask glass glass-strong ${phase === 'ready' ? 'pulse' : ''}`} data-drop="ask" onSubmit={(e) => { e.preventDefault(); submit(); }} key={phase === 'ready' ? 'r' : 'b'}>
        {chips.length > 0 && (
          <div className="chips">
            {chips.map((c) => {
              const p = c.kind === 'person' ? graph?.people[c.id] : null;
              return (
                <span key={c.kind + c.id} className={`chip ${p ? '' : 'nonperson'}`}>
                  {p ? <Avatar name={p.name} photoUrl={p.photoUrl} size={28} /> : <i className={c.kind === 'event' ? 'mk-ev' : 'mk-pl'} />}
                  {p ? first(c) : name(c)}
                  <button type="button" aria-label="Remove" onClick={() => removeChip(c)}>
                    <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <input value={text} onChange={(e) => { setText(e.target.value); if (view === 'network') setFilter(e.target.value); }} placeholder={view === 'network' && !chips.length ? 'Type to filter everyone you know' : placeholder} aria-label="Ask Rooms" />
        <button className="go" type="submit" aria-label="Ask">
          <svg width="17" height="17" viewBox="0 0 16 16" fill="none"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div className="drop">Drop to ask</div>
      </form>
    </div>
  );
}
