'use client';
/**
 * One agent's whole chain of work, opened by clicking the agent: for each person (or event, or page) it worked
 * on, in order, the searches it ran, the pages it read (with their logos), what it learned (each finding with its
 * quote and source), and the people and links it found. A panel with a clear close button; Escape closes it.
 * Only what the session's agent events carry is shown (fleet-data.ts builds the tasks and steps from them).
 */
import { useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { Avatar } from '../Avatar';
import { SiteLogo } from '../SiteLogo';
import { hostOf, type FleetAgent, type FleetStep, type FleetTask } from './fleet-data';
import { goalPerson } from './cloud-nodes';
import { pageWords, siteOfHost, stepWords } from './words';

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const fmtMs = (ms: number | null) => (ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

/** Who or what a goal is about, as a short name: the person it names, else the event, else the page, else its first words. */
export function subjectOf(goal: string | null | undefined): { name: string; person: string | null } {
  const g = (goal ?? '').trim();
  if (!g) return { name: 'Waiting', person: null };
  const person = goalPerson(g);
  if (person) return { name: person, person };
  let m: RegExpExecArray | null;
  if ((m = /sponsors (.+?)(?: \(|\.|$)/i.exec(g))) return { name: m[1].trim(), person: null };
  if ((m = /https?:\/\/[^\s)]+/.exec(g))) return { name: cap(pageWords(m[0].replace(/[.,]$/, '')) ?? hostOf(m[0]) ?? 'A page'), person: null };
  // a goal that names no one and no page has no short name: the caller says "Agent 12" or "Task" instead of cutting the sentence
  return { name: '', person: null };
}

/** a goal as a sentence a person can read: an address in it becomes the page's name */
const goalWords = (goal: string | null | undefined) => (goal ?? '').replace(/https?:\/\/[^\s)]+/g, (u) => pageWords(u.replace(/[.,]$/, '')) ?? hostOf(u) ?? 'a page');

interface Group { key: string; name: string; person: string | null; tasks: FleetTask[] }
/** the agent's tasks in order, one group per subject (back-to-back tasks on the same person share a group) */
function groupsOf(a: FleetAgent): Group[] {
  const out: Group[] = [];
  a.tasks.forEach((t, i) => {
    const s = subjectOf(t.goal);
    const last = out[out.length - 1];
    if (last && last.name === s.name) last.tasks.push(t);
    else out.push({ key: `${i}:${s.name}`, name: s.name, person: s.person, tasks: [t] });
  });
  return out;
}

const SEARCH = 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.6 10.6 14 14';
const CHECK = 'M3.5 8.5 6.5 11.5 12.5 4.5';
const DOT = 'M8 8h.01';
const Glyph = ({ d }: { d: string }) => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;

function Step({ s }: { s: FleetStep }) {
  const f = s.finding;
  const page = s.tool === 'fetch' || s.tool === 'read';
  return (
    <li className={`as-step ${f ? 'found' : ''}`}>
      {page && s.host ? <SiteLogo site={siteOfHost(s.host) ?? s.host} host={s.host} size={14} className="as-ic" />
        : <span className="as-ic" aria-hidden><Glyph d={s.tool === 'search' ? SEARCH : f || s.tool === 'verify' ? CHECK : DOT} /></span>}
      <div className="as-tx">
        {f ? (
          <>
            <span className="as-k">Learned</span>
            <b>{f.claim}</b>
            {f.quote && <q>{f.quote.replace(/^[“"]|[”"]$/g, '')}</q>}
            <span className="as-meta">
              {f.source && <a href={f.source} target="_blank" rel="noreferrer">{cap(pageWords(f.source) ?? f.host ?? 'Source')}</a>}
              <span>{f.verified ? 'Verified against the page' : 'Not verified yet'}</span>
            </span>
          </>
        ) : (
          <>
            {page && s.url ? <a className="as-main" href={s.url} target="_blank" rel="noreferrer">{stepWords(s)}</a> : <span className="as-main">{stepWords(s)}</span>}
            {page && s.host && <span className="as-meta"><span>{s.host}</span>{s.ms != null && <span className="tnum">{fmtMs(s.ms)}</span>}</span>}
          </>
        )}
      </div>
    </li>
  );
}

/** the people a group's findings name (people in your map whose name appears in a claim), and the pages they cite */
function Found({ g }: { g: Group }) {
  const graph = useRooms((s) => s.graph);
  const { people, links } = useMemo(() => {
    const findings = g.tasks.flatMap((t) => t.steps.map((s) => s.finding).filter((f): f is NonNullable<typeof f> => !!f));
    const text = findings.map((f) => f.claim).join(' \n ').toLowerCase();
    const people = graph && text ? Object.values(graph.people).filter((p) => p.name.trim().length >= 4 && text.includes(p.name.trim().toLowerCase())).slice(0, 8) : [];
    const links = [...new Set(findings.map((f) => f.source).filter((u): u is string => !!u && /^https?:/.test(u)))].slice(0, 6);
    return { people, links };
  }, [g, graph]);
  if (!people.length && !links.length) return null;
  return (
    <div className="as-found">
      {people.length > 0 && (
        <div>
          <span className="as-k">People found</span>
          <ul className="as-people">{people.map((p) => <li key={p.id}><Avatar name={p.name} photoUrl={p.photoUrl} size={24} /><span>{p.name}</span></li>)}</ul>
        </div>
      )}
      {links.length > 0 && (
        <div>
          <span className="as-k">Links found</span>
          <ul className="as-links">{links.map((u) => <li key={u}><a href={u} target="_blank" rel="noreferrer"><SiteLogo site={siteOfHost(hostOf(u)) ?? hostOf(u) ?? ''} host={hostOf(u)} size={14} className="as-ic" /><span>{cap(pageWords(u) ?? u)}</span><em>{hostOf(u)}</em></a></li>)}</ul>
        </div>
      )}
    </div>
  );
}

export function AgentSheet({ a, onClose }: { a: FleetAgent; onClose: () => void }) {
  const graph = useRooms((s) => s.graph);
  const groups = useMemo(() => groupsOf(a), [a, a.v]);
  const x = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    x.current?.focus({ preventScroll: true });
    // capture, so Escape closes the sheet first and the view under it stays open
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  if (typeof document === 'undefined') return null;
  const pages = new Set(a.tasks.flatMap((t) => t.steps.filter((s) => (s.tool === 'fetch' || s.tool === 'read') && s.url).map((s) => s.url!))).size;
  const sum = [pages ? `${pages} ${pages === 1 ? 'page' : 'pages'} read` : null, a.findings ? `${a.findings} ${a.findings === 1 ? 'finding' : 'findings'}` : null, a.verified ? `${a.verified} verified` : null].filter(Boolean).join(' · ');
  return createPortal(
    <div className="as-veil" onClick={onClose}>
      <aside className="as" role="dialog" aria-modal="true" aria-label={`Agent ${a.slot}: everything it did`} onClick={(e) => e.stopPropagation()}>
        <header className="as-hd">
          <div>
            <h2>Agent {a.slot}</h2>
            <p>{sum || 'Nothing done yet'}</p>
          </div>
          <button ref={x} type="button" className="as-x" onClick={onClose} aria-label="Close"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg><span>Close</span><kbd>Esc</kbd></button>
        </header>
        <div className="as-body">
          {groups.length === 0 && <p className="as-empty">This agent is waiting for a lead from another agent.</p>}
          {groups.map((g) => {
            const p = g.person && graph ? Object.values(graph.people).find((q) => q.name.toLowerCase() === g.person!.toLowerCase()) : null;
            return (
              <section key={g.key} className="as-group">
                <header>
                  {g.person ? <Avatar name={g.name} photoUrl={p?.photoUrl ?? null} size={36} /> : null}
                  <div><h3>{g.name || 'Task'}</h3><p>{goalWords(g.tasks[0].goal)}</p></div>
                </header>
                {g.tasks.map((t, i) => (
                  <div key={i} className="as-task">
                    {(() => {
                      const note = [i > 0 && t.goal !== g.tasks[0].goal ? goalWords(t.goal) : null, t.fromSlot != null ? `A lead from agent ${t.fromSlot}` : null, t.recalled ? 'Fetched from an earlier run' : null].filter(Boolean).join(' · ');
                      return note ? <p className="as-note">{note}</p> : null;
                    })()}
                    <ol>{t.steps.map((s, j) => <Step key={j} s={s} />)}</ol>
                    {t.steps.length === 0 && <p className="as-note">No steps yet.</p>}
                  </div>
                ))}
                <Found g={g} />
              </section>
            );
          })}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
