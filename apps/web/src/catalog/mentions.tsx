'use client';
/**
 * Names in an answer as links to the person's page. Only the names core returned in the answer's
 * `mentions` are linked (core decides which name is which person; nothing here matches names itself).
 */
import { createContext, useContext, type ReactNode } from 'react';
import { openPerson } from '@/ui/openPerson';

import { splitMentions, type Mention } from '@/ui/mentionText';

export type { Mention };

const personHref = (id: string) => {
  if (typeof window === 'undefined') return `?p=${encodeURIComponent(id)}`;
  const u = new URL(window.location.href);
  u.searchParams.set('p', id);
  return `${u.pathname}${u.search}`;
};

const Ctx = createContext<Mention[]>([]);

export function MentionsProvider({ mentions, children }: { mentions: Mention[] | undefined; children: ReactNode }) {
  return <Ctx.Provider value={mentions ?? []}>{children}</Ctx.Provider>;
}

/** Text with each mentioned name as a link that opens their page in the companion. */
export function Linked({ text }: { text: string | null | undefined }) {
  const mentions = useContext(Ctx);
  if (!text) return null;
  const parts = splitMentions(text, mentions);
  if (parts.length === 1 && typeof parts[0] === 'string') return <>{text}</>;
  return (
    <>
      {parts.map((p, i) => typeof p === 'string' ? p : (
        <a
          key={i}
          // a real link to their page (?p=<id>), opened in place; inline, so a one-line row still truncates
          href={personHref(p.id)}
          className="nlink"
          title={`Open ${p.name}`}
          // rows open or drag on pointer down: a name inside one is its own target
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // a new tab keeps the browser's way
            e.preventDefault();
            e.stopPropagation();
            openPerson({ personId: p.id, name: p.name });
          }}
        >{p.name}</a>
      ))}
    </>
  );
}
