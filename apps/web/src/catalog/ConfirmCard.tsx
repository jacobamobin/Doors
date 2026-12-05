'use client';
import { useState } from 'react';
import { useRooms } from '@/state/store';
import { confirmAction, isFixture } from '@/state/api';
import { hostOf } from '@/ui/Avatar';

type Result = { ok: boolean; error?: string; pages?: { url: string; title: string }[] };

/** An action the agent proposes but never takes on its own: adding an event, or researching. */
export function ConfirmCard({ action, label, payload }: { action: 'add_event' | 'research'; label: string; payload: Record<string, unknown> }) {
  const sessionId = useRooms((s) => s.sessionId);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const [res, setRes] = useState<Result | null>(null);
  const run = async () => {
    setState('busy');
    try {
      const r: Result = !isFixture() && sessionId ? await confirmAction(sessionId, action, payload) : { ok: true };
      setRes(r);
      setState(r.ok ? 'done' : 'failed');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className={`c-confirm comp ${state}`}>
      <div className="row">
        <div className="bd">{label}</div>
        {state === 'done' ? (
          <span className="yes">{action === 'add_event' ? 'Added' : 'Done'}</span>
        ) : (
          <button className="btn accent sm" disabled={state === 'busy'} onClick={run}>
            {state === 'busy' ? <><i className="spin light" />{action === 'add_event' ? 'Adding' : 'Researching'}</> : state === 'failed' ? 'Try again' : action === 'add_event' ? 'Add event' : 'Research it'}
          </button>
        )}
      </div>
      {state === 'busy' && action === 'research' && <div className="sub" style={{ marginTop: 6 }}>Reading public pages. This takes up to 20 seconds.</div>}
      {state === 'done' && action === 'add_event' && <div className="sub" style={{ marginTop: 6 }}>It will rise on the map once the page is read.</div>}
      {state === 'failed' && res?.error && <div className="err" style={{ marginTop: 6 }}>{res.error}</div>}
      {state === 'done' && res?.pages && res.pages.length > 0 && (
        <div className="cpages">
          {res.pages.slice(0, 4).map((p) => (
            <a key={p.url} className="hchip" href={p.url} target="_blank" rel="noreferrer" title={p.title}>{p.title || hostOf(p.url)}<span className="ext">↗</span></a>
          ))}
        </div>
      )}
    </div>
  );
}
