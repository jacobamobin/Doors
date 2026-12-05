'use client';
import { useState } from 'react';
import { useRooms } from '@/state/store';
import { addEvent, fetchDoor, isFixture } from '@/state/api';
import type { NodeRef } from '@rooms/core';

/** An action the agent proposes but never takes on its own: adding an event, or researching a place. */
export function ConfirmCard({ action, label, payload }: { action: 'add_event' | 'research'; label: string; payload: Record<string, unknown> }) {
  const sessionId = useRooms((s) => s.sessionId);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const run = async () => {
    setState('busy');
    try {
      if (!isFixture() && sessionId) {
        if (action === 'add_event' && typeof payload.url === 'string') await addEvent(sessionId, payload.url);
        else if (action === 'research' && payload.target) await fetchDoor(sessionId, payload.target as NodeRef);
      }
      setState('done');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="c-confirm comp">
      <div className="bd">{label}</div>
      {state === 'done' ? (
        <span className="yes">{action === 'add_event' ? 'Added. It will appear on the map.' : 'Researching. People will appear on the map.'}</span>
      ) : (
        <button className="btn accent sm" disabled={state === 'busy'} onClick={run}>{state === 'failed' ? 'Try again' : action === 'add_event' ? 'Add event' : 'Research it'}</button>
      )}
    </div>
  );
}
