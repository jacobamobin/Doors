'use client';
import { useEffect, useState } from 'react';
import { useRooms } from '@/state/store';
import { AnswerView } from '@/catalog/answer';

export function AnswerPanel() {
  const answers = useRooms((s) => s.answers);
  const dismiss = useRooms((s) => s.dismissAnswer);
  // only the newest answer is open; earlier ones fold to their question and reopen on click
  const [open, setOpen] = useState<number | null>(null);
  const newest = answers[0]?.id;
  useEffect(() => setOpen(null), [newest]);
  const foldedN = Math.max(0, answers.length - 1);
  return (
    <div className="answers">
      {answers.map((a) => {
        const folded = a.id !== (open ?? newest);
        return (
        <div key={a.id} className={`card glass glass-strong ${folded ? 'folded' : 'open'}`} style={folded ? undefined : { maxHeight: `calc(100vh - 178px - ${foldedN * 52}px)` }} onClick={folded ? () => setOpen(a.id) : undefined}>
          <button className="x" aria-label="Close" onClick={(e) => { e.stopPropagation(); dismiss(a.id); }}>
            <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
          <div className="kicker" style={{ paddingRight: 30 }}>{a.query}</div>
          {!folded && <AnswerView answer={a} />}
        </div>
        );
      })}
    </div>
  );
}
