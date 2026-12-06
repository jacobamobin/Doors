'use client';
import { useEffect, useRef, useState } from 'react';

/** A tie's quote, when an agent extracted it: the words on the page and where they were read. */
export interface Quoted { quote?: unknown; extractor?: unknown; sourceUrl?: unknown; model?: unknown }

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

/** A small "quote" button that opens the evidence: the quote, its page, and who read it. Null without a quote. */
export function EvidenceQuote({ e }: { e: Quoted }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (ev: PointerEvent) => { if (!box.current?.contains(ev.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', off);
    return () => window.removeEventListener('pointerdown', off);
  }, [open]);
  const quote = typeof e.quote === 'string' && e.quote.trim() ? e.quote.trim() : null;
  if (!quote) return null;
  const url = typeof e.sourceUrl === 'string' ? e.sourceUrl : null;
  const telus = e.extractor === 'qwen-telus';
  return (
    <span className="evq" ref={box} onPointerDown={(ev) => ev.stopPropagation()}>
      <button type="button" className="evq-btn" aria-expanded={open} onClick={(ev) => { ev.stopPropagation(); setOpen(!open); }} title="Show the quote">“”</button>
      {open && (
        <span className="evq-pop" role="dialog">
          <q>{quote}</q>
          {url && <a href={url} target="_blank" rel="noreferrer">{hostOf(url)} ↗</a>}
          {telus && <small>Read by an agent on Canadian GPUs</small>}
        </span>
      )}
    </span>
  );
}
