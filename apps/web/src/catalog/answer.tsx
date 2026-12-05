'use client';
import type { Answer } from '@/state/store';

export function AnswerView({ answer }: { answer: Answer }) {
  return <div className="sub" style={{ marginTop: 8 }}>{answer.chips.length} item(s)</div>;
}
