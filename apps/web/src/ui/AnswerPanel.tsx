'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { AnswerView } from '@/catalog/answer';

type Ev = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const hostOf = (u: string | null) => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : null; } catch { return null; } };

/**
 * When a question sends agents out (stream events with role "answer"), the fan-out sits beside the
 * answer: how many agents, the pages they checked, and the quotes the answer used, each linked to its page.
 */
function FanOut({ answerId }: { answerId: number }) {
  const evs = useRooms((s) => s.agentEvents);
  const since = useRef<Record<number, number>>({});
  if (since.current[answerId] == null) since.current[answerId] = Date.now() - 1500;
  const [open, setOpen] = useState(false);
  const data = useMemo(() => {
    const from = since.current[answerId];
    const mine = (evs as unknown as Ev[]).filter((e) => e.role === 'answer' && Date.parse(String(e.at)) >= from);
    if (!mine.length) return null;
    const agents = new Set(mine.map((e) => String(e.slot ?? e.agentId ?? e.agent ?? '')));
    const pages = new Map<string, { url: string; title: string | null; host: string | null }>();
    const quotes: { text: string; url: string | null }[] = [];
    for (const e of mine) {
      const url = str(e.url);
      if (url && !pages.has(url)) pages.set(url, { url, title: str(e.title), host: str(e.domain) ?? hostOf(url) });
      const qs = Array.isArray(e.quotes) ? e.quotes : e.quote != null ? [e.quote] : [];
      for (const q of qs) {
        const text = typeof q === 'string' ? q : q && typeof q === 'object' ? str((q as Ev).text) : null;
        const used = !(q && typeof q === 'object' && (q as Ev).used === false) && e.used !== false;
        if (text && used) quotes.push({ text, url: (q && typeof q === 'object' ? str((q as Ev).url) : null) ?? url });
      }
    }
    return { agents: agents.size, pages: [...pages.values()], quotes };
  }, [evs, answerId]);
  if (!data) return null;
  return (
    <div className={`fanout ${open ? 'open' : ''}`}>
      <button type="button" className="fo-sum" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="sw-pdot live" />
        {data.agents} agent{data.agents === 1 ? '' : 's'} checked {data.pages.length} page{data.pages.length === 1 ? '' : 's'}{data.quotes.length ? ` · ${data.quotes.length} quote${data.quotes.length === 1 ? '' : 's'} used` : ''}
      </button>
      {open && (
        <div className="fo-list">
          {data.quotes.map((q, i) => (
            <a key={'q' + i} className="fo-q" href={q.url ?? undefined} target="_blank" rel="noreferrer">“{q.text}”{q.url && <small>{hostOf(q.url)}</small>}</a>
          ))}
          {data.pages.map((p) => <a key={p.url} className="fo-pg" href={p.url} target="_blank" rel="noreferrer"><b>{p.host}</b> {p.title ?? ''}</a>)}
        </div>
      )}
    </div>
  );
}

export function AnswerPanel() {
  const answers = useRooms((s) => s.answers);
  const dismiss = useRooms((s) => s.dismissAnswer);
  // only the newest answer is open; earlier ones fold to their question and reopen on click
  const [open, setOpen] = useState<number | null>(null);
  const newest = answers[0]?.id;
  useEffect(() => setOpen(null), [newest]);
  // the open answer gets the column: at most one earlier question stays folded under it
  const openId = open ?? newest;
  const prev = answers.find((a) => a.id !== openId);
  const shown = answers.filter((a) => a.id === openId || a === prev);
  return (
    <div className="answers">
      {shown.map((a) => {
        const folded = a.id !== openId;
        return (
        <div key={a.id} className={`card glass glass-strong ${folded ? 'folded' : 'open'}`} style={folded ? undefined : { maxHeight: 'calc(100vh - 156px - var(--fold, 0px))' }} onClick={folded ? () => setOpen(a.id) : undefined}>
          <button className="x" aria-label="Close" onClick={(e) => { e.stopPropagation(); dismiss(a.id); }}>
            <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
          <div className="kicker" style={{ paddingRight: 30 }}>{a.query}</div>
          {!folded && <FanOut answerId={a.id} />}
          {!folded && <AnswerView answer={a} />}
        </div>
        );
      })}
    </div>
  );
}
