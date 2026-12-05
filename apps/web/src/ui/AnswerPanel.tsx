'use client';
import { useRooms } from '@/state/store';
import { AnswerView } from '@/catalog/answer';

export function AnswerPanel() {
  const answers = useRooms((s) => s.answers);
  const dismiss = useRooms((s) => s.dismissAnswer);
  return (
    <div className="answers">
      {answers.map((a) => (
        <div key={a.id} className="card glass glass-strong">
          <button className="x" aria-label="Close" onClick={() => dismiss(a.id)}>
            <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
          <div className="kicker" style={{ paddingRight: 30 }}>{a.query}</div>
          <AnswerView answer={a} />
        </div>
      ))}
    </div>
  );
}
