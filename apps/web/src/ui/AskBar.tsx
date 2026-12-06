'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isDemo, isFixture } from '@/state/api';
import type { Graph, NodeRef } from '@rooms/core';
import { useRooms } from '@/state/store';
import { eventTime, indexGraph, knows, nodeName } from '@/state/graph';
import { Avatar } from './Avatar';
import { hereNowEvent } from './HereNow';
import { world } from '@/world/instance';
import { eventOnNow } from '@/catalog/local';
import { turnLocationOn } from './location';

const short = (s: string, n = 28) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** The team-up room: where you are right now, else the event on right now, else one named "HackAI". */
function teamUpEvent(g: Graph) {
  const here = hereNowEvent(g);
  if (here && g.events[here]) return g.events[here];
  const on = eventOnNow(g);
  if (on) return on;
  return Object.values(g.events).filter((e) => /hack\s*ai/i.test(e.name)).sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? ''))[0] ?? null;
}
/** The rehearsed door, which shows all three tiers (known, one hop, judges). */
const doorEvent = (g: Graph) => Object.values(g.events).find((e) => /^\s*hack\s+the\s+valley\s+x\s*$/i.test(e.name)) ?? Object.values(g.events).find((e) => /hack\s+the\s+valley\s+x\b/i.test(e.name)) ?? null;

/** Three starting questions drawn from this person's own graph, never from a fixed script. */
function suggestFrom(g: Graph | null): string[] {
  if (!g) return [];
  const out: string[] = [];
  const now = Date.now();
  const evs = Object.values(g.events).map((e) => ({ e, t: eventTime(g, e.id) }));
  // where they are right now comes first (else a HackAI event, else their most recent hackathon)
  const team = teamUpEvent(g);
  const hack = team ? { e: team } : evs.filter(({ e, t }) => e.kind === 'hackathon' && t <= now + 864e5).sort((a, b) => b.t - a.t)[0];
  if (hack) out.push(`Who should I team with at ${team ? hack.e.name : short(hack.e.name)}?`);
  // a door: the place with the most public ties (people who work there or hold a role)
  const htv = doorEvent(g);
  if (htv) out.push(`Who can get me into ${htv.name}?`);
  const ties = new Map<string, number>();
  for (const ed of g.edges) if ((ed.kind === 'works_at' || ed.kind === 'role_at') && ed.dst.kind === 'place') ties.set(ed.dst.id, (ties.get(ed.dst.id) ?? 0) + 1);
  const door = [...ties].sort((a, b) => b[1] - a[1])[0];
  if (!htv && door && g.places[door[0]]) {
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
  // (a teammate of one of your own teammates: two real built-together links, so there is always a route)
  const mateOf = (id: string) => g.edges.filter((e) => e.kind === 'teammate' && (e.src.id === id || e.dst.id === id)).map((e) => (e.src.id === id ? e.dst.id : e.src.id));
  const myMates = new Set(mateOf(g.meId));
  let far: string | null = null;
  for (const m of myMates) for (const b of mateOf(m)) if (!far && b !== g.meId && !myMates.has(b) && g.people[b]) far = g.people[b].name;
  if (!far) far = Object.values(g.people).find((p) => p.id !== g.meId && !known.has(p.id))?.name ?? null;
  // the venue of your latest room, and the place with the most public ties
  const mine = [...(ix.attended.get(g.meId) ?? [])].map((id) => g.events[id]).filter(Boolean).sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? ''));
  const venue = mine.map((e) => (e.placeId ? g.places[e.placeId] : null)).find((p) => p && p.name.length <= 40) ?? null;
  const company = Object.values(g.places).find((p) => /company|office|startup|employer/i.test(p.kind));
  // the rehearsed door: Hack the Valley X shows all three tiers (known, one hop, judges)
  const htv = doorEvent(g);
  const hired = company ? `Who can get me hired at ${company.name}?` : null;
  const door = (htv ? `Who can get me into ${htv.name}?` : null) ?? base.find((q) => /hired at|get me into/.test(q)) ?? (company ? `Who can get me hired at ${company.name}?` : venue ? `Who can get me into ${venue.name}?` : 'Who do I know near here?');
  const two = [...known].filter((id) => g.people[id]).slice(0, 2);
  // key 1: the team-up question for where you are right now, else a HackAI event (full name)
  const team = teamUpEvent(g);
  const all = [
    team ? `Who should I team with at ${team.name}?` : base[0] ?? 'Who should I team with?',
    door,
    'Who have I built the most with?',
    far ? `How do I get introduced to ${far}?` : 'Who should I meet next?',
    // key 5: the company door the demo shows (a route through Aathithya to David Vu)
    'Who can get me hired at IBM?',
    two.length === 2 ? `How do ${g.people[two[0]].name.split(' ')[0]} and ${g.people[two[1]].name.split(' ')[0]} connect?` : 'Who do I know near here?',
  ];
  return all;
}

/** A name being typed (a person, room or place), not a question: only then does the list open. */
const QWORD = /^(who|what|whats|what's|how|where|when|why|which|can|could|should|do|does|did|is|are|show|find|tell|list|give|help|i|my|me)\b/i;
const nameLike = (q: string) => q.length >= 2 && q.length <= 48 && !/[?]/.test(q) && q.split(/\s+/).length <= 4 && !QWORD.test(q);

type Hit = { key: string; label: string; sub: string; ref?: NodeRef; ask?: string };

/** As-you-type matches: people, rooms and places on your map, then places from the web search. */
function useTypeahead(text: string, graph: Graph | null, origin: { lat: number; lng: number } | null, on: boolean) {
  const [remote, setRemote] = useState<Hit[]>([]);
  // the web search is in flight for this query (shown as a shimmer row straight away)
  const [searching, setSearching] = useState(false);
  const q = text.trim().toLowerCase();
  const local = useMemo((): Hit[] => {
    if (!on || !graph || !nameLike(q)) return [];
    const out: Hit[] = [];
    const hit = (name: string) => name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || name.toLowerCase().startsWith(q);
    for (const p of Object.values(graph.people)) if (p.id !== graph.meId && hit(p.name)) out.push({ key: 'p' + p.id, label: p.name, sub: p.headline ?? 'Person', ref: { kind: 'person', id: p.id } });
    for (const e of Object.values(graph.events)) if (hit(e.name)) out.push({ key: 'e' + e.id, label: e.name, sub: 'Event', ref: { kind: 'event', id: e.id } });
    for (const pl of Object.values(graph.places)) if (hit(pl.name)) out.push({ key: 'l' + pl.id, label: pl.name, sub: pl.kind, ref: { kind: 'place', id: pl.id } });
    return out.slice(0, 5);
  }, [graph, q, on]);
  useEffect(() => {
    setRemote([]);
    if (!on || !nameLike(q) || isFixture()) { setSearching(false); return; }
    setSearching(true);
    const ac = new AbortController();
    const t = setTimeout(() => {
      const u = `/api/places/search?q=${encodeURIComponent(q)}${origin ? `&lat=${origin.lat}&lng=${origin.lng}` : ''}`;
      fetch(u, { signal: ac.signal })
        .then((r) => r.json())
        .then((j: { places?: { id: string; name: string; kind: string; address?: string }[] }) =>
          setRemote((j.places ?? []).filter((pl) => !graph?.places[pl.id]).slice(0, 3).map((pl) => ({ key: 'r' + pl.id, label: pl.name, sub: pl.address || pl.kind, ask: /company|office|startup|employer/i.test(pl.kind) ? `Who can get me hired at ${pl.name}?` : `Who can get me into ${pl.name}?` }))),
        )
        .catch(() => {})
        .finally(() => { if (!ac.signal.aborted) setSearching(false); });
    }, 220);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q, on, origin, graph]);
  return { hits: [...local, ...remote].slice(0, 6), searching, typed: on && nameLike(q) };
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
  // coordinates go with a place search only when the user shared their location
  const origin = useRooms((s) => (s.located ? s.origin : null));
  const [sel, setSel] = useState(0);
  const [closed, setClosed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  /** a demo key pressed before the map was ready: it fires (and its Enter with it) once the map is */
  const pending = useRef<{ n: number; go: boolean } | null>(null);
  const [waiting, setWaiting] = useState(false);
  /** the current submit, for the page-level Return (the key listener is set up once) */
  const submitRef = useRef<() => void>(() => {});
  // Return with a filled ask bar and nothing else focused (the page itself) sends it
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target;
      if (e.key !== 'Enter' || e.repeat || pending.current || !(t === document.body || t === document.documentElement) || !inputRef.current?.value.trim()) return;
      e.preventDefault();
      submitRef.current();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  useEffect(() => {
    if (!isDemo()) return;
    const put = (n: number, go: boolean) => {
      const q = demoQuestions(useRooms.getState().graph)[n - 1];
      if (!q) return false;
      if (go) { useRooms.getState().ask(q); setText(''); return true; }
      setText(q);
      setClosed(true);
      // focus now, so an Enter pressed straight after lands in the input; once React has written the value
      // the text is selected (focus again: an answer's card may have taken it meanwhile)
      inputRef.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus({ preventScroll: true }); el.select(); } });
      return true;
    };
    const k = (e: KeyboardEvent) => {
      // the ask bar keeps focus after an answer, so an empty ask bar takes the keys too
      const t = e.target;
      const typing = (t instanceof HTMLInputElement && !(t === inputRef.current && t.value.trim() === '')) || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable);
      // Enter straight after an early key: it waits with the key
      if (pending.current && e.key === 'Enter' && !typing) { e.preventDefault(); e.stopPropagation(); pending.current.go = true; return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const n = Number(e.key);
      if (!(n >= 1 && n <= 6)) return;
      const ph = useRooms.getState().phase;
      if (ph !== 'ready') {
        // too early (the map is still loading): hold the key and say so on the ask bar
        // (a ?s= link starts on the entry screen while its session loads: that counts as loading too)
        if ((ph === 'enter' || ph === 'candidates') && !new URLSearchParams(window.location.search).has('s')) return;
        e.preventDefault();
        e.stopPropagation();
        pending.current = { n, go: false };
        setWaiting(true);
        return;
      }
      if (!demoQuestions(useRooms.getState().graph)[n - 1]) return;
      e.preventDefault();
      e.stopPropagation();
      put(n, false);
    };
    // capture phase: decided before the focused ask bar can take the digit as text
    window.addEventListener('keydown', k, true);
    const off = useRooms.subscribe((s) => {
      if (s.phase !== 'ready' || !s.graph || !pending.current) return;
      const p = pending.current;
      pending.current = null;
      setWaiting(false);
      // after the landing has started, so the question does not race the first frame
      setTimeout(() => put(p.n, p.go), 120);
    });
    return () => { window.removeEventListener('keydown', k, true); off(); };
  }, []);
  const { hits, searching, typed } = useTypeahead(text, graph, origin, phase === 'ready' && view === 'map' && !/^https?:/i.test(text.trim()));
  // the list opens as soon as a name is being typed: own-map matches, then a shimmer row while the web
  // search runs, then its places; or a plain "nothing found" line
  const showHits = typed && !closed && (hits.length > 0 || searching || text.trim().length >= 3);
  const select = useRooms((s) => s.select);
  const choose = (h: Hit) => {
    if (!h) return;
    // a place on your map opens its card (with "Who can get me in?"); nothing is ever sent from here
    if (h.ref?.kind === 'place') { select(h.ref); world()?.flyTo(h.ref); setText(''); inputRef.current?.blur(); }
    else if (h.ref) { addChip(h.ref); setText(''); }
    else if (h.ask) { setText(h.ask); setClosed(true); requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(h.ask!.length, h.ask!.length); } }); }
  };
  const show = phase === 'building' || phase === 'ready';
  const name = (n: NodeRef) => (graph ? nodeName(graph, n) : '');
  const first = (n: NodeRef) => name(n).split(' ')[0];
  const people = chips.filter((c) => c.kind === 'person');
  const placeholder = empty
    ? 'Paste a Luma link to add your first event'
    : chips.length === 0
      ? 'Ask about a person, a door or a path'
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
  // nothing on right now (location off, no event link yet): say how to add where you are
  const noNow = !!graph && !hereNowEvent(graph) && !eventOnNow(graph);
  const [locBusy, setLocBusy] = useState(false);
  const [linkHint, setLinkHint] = useState(false);
  const submit = (q?: string) => {
    const query = (q ?? text).trim() || (chips.length ? placeholder : '');
    if (!query) return;
    ask(query);
    setText('');
    setLinkHint(false);
  };
  submitRef.current = () => submit();
  return (
    <div className={`askwrap reveal ${show ? '' : 'off'} ${answered ? 'beside' : ''}`}>
      {showHits && (
        <div className="hits glass glass-strong" role="listbox">
          {hits.map((h, i) => (
            <button key={h.key} type="button" role="option" aria-selected={i === sel} className={`hit ${i === sel ? 'on' : ''}`} onPointerEnter={() => setSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(h)}>
              <i className={h.ref?.kind === 'person' ? 'mk-pe' : h.ref?.kind === 'event' ? 'mk-ev' : 'mk-pl'} />
              <b>{h.label}</b><small>{h.ref ? h.sub : `${h.sub} · on the web`}</small>
            </button>
          ))}
          {searching && <div className="hit wait" aria-live="polite"><i className="mk-pl" /><span className="skel" /><small>Searching places…</small></div>}
          {!searching && !hits.length && <div className="hit none" aria-live="polite"><small>No people, rooms or places match “{text.trim()}”. Press Enter to ask anyway.</small></div>}
        </div>
      )}
      {phase === 'ready' && suggestions.length > 0 && !showHits && noNow && view === 'map' && (
        <div className="nownote" role="note">
          <button type="button" className="lnk" disabled={locBusy} onClick={async () => { setLocBusy(true); try { await turnLocationOn(); } finally { setLocBusy(false); } }}>{locBusy ? 'Finding you…' : 'Turn on location'}</button>
          {' or '}
          <button type="button" className="lnk" onClick={() => { setLinkHint(true); setText(''); inputRef.current?.focus(); }}>paste your event link</button>
          {' to add where you are now'}
        </div>
      )}
      {phase === 'ready' && suggestions.length > 0 && !showHits && (
        <div className="sugg" key={readyAt ?? 0}>
          {suggestions.map((s, i) => (
            <button key={s} className={`sg glass ${i === 0 ? 'glow' : ''}`} style={{ animationDelay: `${700 + i * 90}ms` }} onClick={() => submit(s)}>{s}</button>
          ))}
        </div>
      )}
      <form className={`ask glass glass-strong ${phase === 'ready' ? 'pulse' : ''} ${waiting ? 'waiting' : ''}`} data-drop="ask" onSubmit={(e) => { e.preventDefault(); submit(); }} key={phase === 'ready' ? 'r' : 'b'}>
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
            if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); setSel((sel + 1) % hits.length); }
            else if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); setSel((sel - 1 + hits.length) % hits.length); }
            else if (e.key === 'Escape') setClosed(true);
            else if (hits.length && (e.key === 'Tab' || (e.key === 'Enter' && sel > 0))) { e.preventDefault(); choose(hits[sel]); }
          }}
          onBlur={() => setClosed(true)} onFocus={() => setClosed(false)} placeholder={waiting ? 'Loading your map…' : view === 'network' && !chips.length ? 'Type to filter everyone you know' : linkHint && !chips.length ? 'Paste a Luma or Devpost link for the event you are at' : placeholder} aria-label="Ask Doors" />
        <button className="go" type="submit" aria-label="Ask">
          <svg width="17" height="17" viewBox="0 0 16 16" fill="none"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div className="drop">Drop to ask</div>
      </form>
    </div>
  );
}
