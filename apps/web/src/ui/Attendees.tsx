'use client';
/**
 * Who was at an event, from public pages only: hosts and judges first, then the rest. The header
 * says how many registered and how many we can name; six rows show, and "Show all" opens the full
 * list inside the card with its own scroll and a filter (the server's `q`). A person who is in your
 * graph is a button: it focuses them on the map.
 */
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { world } from '@/world/instance';

type Role = 'host' | 'judge' | 'participant' | 'guest';
interface Attendee { personId: string; name: string; handle: string | null; url: string | null; role: Role; source: string }
interface Page { total: number; registeredCount: number | null; attendees: Attendee[] }

const ROLE: Record<Role, string> = { host: 'Host', judge: 'Judge', participant: 'Built here', guest: 'Guest' };
const PAGE = 50;

async function fetchPage(eventId: string, q: string, offset: number, limit: number): Promise<Page> {
  const u = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (q.trim()) u.set('q', q.trim());
  const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/attendees?${u}`);
  if (!res.ok) throw new Error(`attendees ${res.status}`);
  return res.json();
}

export function AttendeesSection({ eventId, attendeeCount = null }: { eventId: string; attendeeCount?: number | null }) {
  const [first, setFirst] = useState<Page | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setFirst(null); setFailed(false); setAll(false);
    fetchPage(eventId, '', 0, 6).then((p) => live && setFirst(p), () => live && setFailed(true));
    return () => { live = false; };
  }, [eventId]);
  const registered = first?.registeredCount ?? attendeeCount;
  if (failed || (!first && registered == null)) return null;
  const total = first?.total ?? 0;
  // a registered count below the names we found is stale: never show a total smaller than the named count
  const reg = registered != null && registered >= total ? registered : null;
  const head = [reg != null ? `${reg.toLocaleString('en-CA')} registered` : null, total > 0 ? `${total.toLocaleString('en-CA')} we can name` : null].filter(Boolean).join(' · ');
  return (
    <div className="att">
      <div className="sect">{head || 'Who was there'}</div>
      {!first && <div className="att-list">{[0, 1, 2].map((i) => <div key={i} className="att-row skel-row"><span className="skel" /></div>)}</div>}
      {first && total > 0 && !all && (
        <>
          <div className="att-list">{first.attendees.slice(0, 6).map((a) => <Row key={a.personId} a={a} />)}</div>
          {total > 6 && <button className="lnk att-more" onClick={() => setAll(true)}>Show all {total.toLocaleString('en-CA')}</button>}
        </>
      )}
      {first && all && <AllList eventId={eventId} total={total} onClose={() => setAll(false)} />}
    </div>
  );
}

function AllList({ eventId, total, onClose }: { eventId: string; total: number; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Attendee[]>([]);
  const [count, setCount] = useState(total);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const load = async (query: string, offset: number) => {
    const my = ++seq.current;
    setBusy(true);
    try {
      const p = await fetchPage(eventId, query, offset, PAGE);
      if (my !== seq.current) return;
      setCount(p.total);
      setRows((r) => (offset ? [...r, ...p.attendees] : p.attendees));
    } catch { /* keep what is shown */ } finally { if (my === seq.current) setBusy(false); }
  };
  useEffect(() => {
    const t = setTimeout(() => void load(q, 0), q ? 250 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, eventId]);
  return (
    <div className="att-all">
      <div className="att-filter">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden><circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="1.5" /><path d="m10.5 10.5 3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name" aria-label="Filter attendees" />
        {busy && <i className="spin" />}
        <button className="lnk" onClick={onClose}>Less</button>
      </div>
      <div className="att-scroll" onScroll={(e) => { const el = e.currentTarget; if (!busy && rows.length < count && el.scrollTop + el.clientHeight > el.scrollHeight - 40) void load(q, rows.length); }}>
        {rows.map((a) => <Row key={a.personId} a={a} />)}
        {!busy && rows.length === 0 && <div className="sub">No one by that name.</div>}
      </div>
    </div>
  );
}

function Row({ a }: { a: Attendee }) {
  const inGraph = useRooms((s) => !!s.graph?.people[a.personId]);
  const body = (
    <>
      <span className="att-n"><b>{a.name}</b>{a.handle && <small>{a.handle.startsWith('@') ? a.handle : `@${a.handle}`}</small>}</span>
      <span className={`att-role r-${a.role}`}>{ROLE[a.role] ?? a.role}</span>
    </>
  );
  if (inGraph) {
    return (
      <button className="att-row in" title="Show on the map" onClick={() => { const r = { kind: 'person' as const, id: a.personId }; useRooms.getState().select(r); world()?.flyTo(r); }}>
        {body}
      </button>
    );
  }
  if (a.url) return <a className="att-row" href={a.url} target="_blank" rel="noreferrer">{body}</a>;
  return <div className="att-row">{body}</div>;
}
