'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isDemo, isFixture } from '@/state/api';
import type { Graph, NodeRef } from '@rooms/core';
import { useRooms } from '@/state/store';
import { eventTime, indexGraph, knows, nodeName } from '@/state/graph';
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

/**
 * `?demo=1` rehearsal aid: keys 1-6 put these in the ask bar (never sent), drawn from the graph so
 * they always have an answer. Hidden from the UI.
 */
function demoQuestions(g: Graph | null): string[] {
  if (!g) return [];
  const base = suggestFrom(g);
  const ix = indexGraph(g);
  const known = knows(g, ix);
  // someone a teammate built with whom you have not met (else anyone you have not met): the intro question
  let far: string | null = null;
  for (const k of known) for (const m of ix.mates.get(k)?.keys() ?? []) if (!far && m !== g.meId && !known.has(m) && g.people[m]) far = g.people[m].name;
  if (!far) far = Object.values(g.people).find((p) => p.id !== g.meId && !known.has(p.id))?.name ?? null;
  // the venue of your latest room, and the place with the most public ties
  const mine = [...(ix.attended.get(g.meId) ?? [])].map((id) => g.events[id]).filter(Boolean).sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? ''));
  const venue = mine.map((e) => (e.placeId ? g.places[e.placeId] : null)).find((p) => p && p.name.length <= 40) ?? null;
  const company = Object.values(g.places).find((p) => /company|office|startup|employer/i.test(p.kind));
  const door = base.find((q) => /hired at|get me into/.test(q)) ?? (company ? `Who can get me hired at ${company.name}?` : venue ? `Who can get me into ${venue.name}?` : 'Who do I know near here?');
  const two = [...known].filter((id) => g.people[id]).slice(0, 2);
  const all = [
    base[0] ?? 'Who should I team with?',
    door,
    'Who have I built the most with?',
    far ? `How do I get introduced to ${far}?` : 'Who should I meet next?',
    "What's coming up?",
    two.length === 2 ? `How do ${g.people[two[0]].name.split(' ')[0]} and ${g.people[two[1]].name.split(' ')[0]} connect?` : 'Who do I know near here?',
  ];
  return all;
}

type Hit = { key: string; label: string; sub: string; ref?: NodeRef; ask?: string };

/** As-you-type matches: people, rooms and places on your map, then places from the web search. */
function useTypeahead(text: string, graph: Graph | null, origin: { lat: number; lng: number } | null, on: boolean) {
  const [remote, setRemote] = useState<Hit[]>([]);
  const q = text.trim().toLowerCase();
  const local = useMemo((): Hit[] => {
    if (!on || !graph || q.length < 2) return [];
    const out: Hit[] = [];
    const hit = (name: string) => name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || name.toLowerCase().startsWith(q);
    for (const p of Object.values(graph.people)) if (p.id !== graph.meId && hit(p.name)) out.push({ key: 'p' + p.id, label: p.name, sub: p.headline ?? 'Person', ref: { kind: 'person', id: p.id } });
    for (const e of Object.values(graph.events)) if (hit(e.name)) out.push({ key: 'e' + e.id, label: e.name, sub: 'Event', ref: { kind: 'event', id: e.id } });
    for (const pl of Object.values(graph.places)) if (hit(pl.name)) out.push({ key: 'l' + pl.id, label: pl.name, sub: pl.kind, ref: { kind: 'place', id: pl.id } });
    return out.slice(0, 5);
  }, [graph, q, on]);
  useEffect(() => {
    setRemote([]);
    if (!on || q.length < 2 || isFixture()) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      const u = `/api/places/search?q=${encodeURIComponent(q)}${origin ? `&lat=${origin.lat}&lng=${origin.lng}` : ''}`;
      fetch(u, { signal: ac.signal })
        .then((r) => r.json())
        .then((j: { places?: { id: string; name: string; kind: string; address?: string }[] }) =>
          setRemote((j.places ?? []).filter((pl) => !graph?.places[pl.id]).slice(0, 3).map((pl) => ({ key: 'r' + pl.id, label: pl.name, sub: pl.address || pl.kind, ask: /company|office|startup|employer/i.test(pl.kind) ? `Who can get me hired at ${pl.name}?` : `Who can get me into ${pl.name}?` }))),
        )
        .catch(() => {});
    }, 220);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q, on, origin, graph]);
  return [...local, ...remote].slice(0, 6);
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
  const addChip = useRooms((s) => s.addChip);
  const origin = useRooms((s) => s.origin);
  const [sel, setSel] = useState(0);
  const [closed, setClosed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isDemo()) return;
    const k = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      if (!(n >= 1 && n <= 6) || useRooms.getState().phase !== 'ready') return;
      const q = demoQuestions(useRooms.getState().graph)[n - 1];
      if (!q) return;
      e.preventDefault();
      setText(q);
      setClosed(true);
      requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(q.length, q.length); } });
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const hits = useTypeahead(text, graph, origin, phase === 'ready' && view === 'map' && !/^https?:/i.test(text.trim()));
  const showHits = hits.length > 0 && !closed;
  const choose = (h: Hit) => {
    if (h.ref) { addChip(h.ref); setText(''); }
    else if (h.ask) { ask(h.ask); setText(''); }
  };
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
    <div className={`askwrap reveal ${show ? '' : 'off'} ${answered ? 'beside' : ''}`}>
      {showHits && (
        <div className="hits glass glass-strong" role="listbox">
          {hits.map((h, i) => (
            <button key={h.key} type="button" role="option" aria-selected={i === sel} className={`hit ${i === sel ? 'on' : ''}`} onPointerEnter={() => setSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(h)}>
              <i className={h.ref?.kind === 'person' ? 'mk-pe' : h.ref?.kind === 'event' ? 'mk-ev' : 'mk-pl'} />
              <b>{h.label}</b><small>{h.sub}</small>
            </button>
          ))}
        </div>
      )}
      {phase === 'ready' && suggestions.length > 0 && !showHits && (
        <div className="sugg" key={readyAt ?? 0}>
          {suggestions.map((s, i) => (
            <button key={s} className={`sg glass ${i === 0 ? 'glow' : ''}`} style={{ animationDelay: `${700 + i * 90}ms` }} onClick={() => submit(s)}>{s}</button>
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
        <input ref={inputRef} value={text} onChange={(e) => { setText(e.target.value); setSel(0); setClosed(false); if (view === 'network') setFilter(e.target.value); }}
          onKeyDown={(e) => {
            if (!showHits) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((sel + 1) % hits.length); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((sel - 1 + hits.length) % hits.length); }
            else if (e.key === 'Escape') setClosed(true);
            else if (e.key === 'Tab' || (e.key === 'Enter' && sel > 0)) { e.preventDefault(); choose(hits[sel]); }
          }}
          onBlur={() => setClosed(true)} onFocus={() => setClosed(false)} placeholder={view === 'network' && !chips.length ? 'Type to filter everyone you know' : placeholder} aria-label="Ask Rooms" />
        <button className="go" type="submit" aria-label="Ask">
          <svg width="17" height="17" viewBox="0 0 16 16" fill="none"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div className="drop">Drop to ask</div>
      </form>
    </div>
  );
}
