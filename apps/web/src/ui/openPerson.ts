/** A person named on a card (a judge, a builder, someone tagged in a post): on the map if they are in your
 *  world, else their own small card (who they are, their posts, and a question to ask about them). */
import { create } from 'zustand';
import { useRooms } from '@/state/store';
import { useCity } from '@/state/city';
import { world } from '@/world/instance';
import { useLightbox } from './Posts';
import { usePersonView } from '@/state/person';
import { isFixture } from '@/state/api';

/** Someone outside your world, shown on a card of their own: what the card that named them knew. */
export interface Peek { personId: string | null; name: string; role?: string | null; at?: string | null; ask: string }
export const usePeek = create<{ p: Peek | null; set: (p: Peek | null) => void }>((set) => ({ p: null, set: (p) => set({ p }) }));

export function openPerson(p: { personId: string | null; name: string; role?: string | null; at?: string | null }, ask = `Which hackathons has ${p.name} been to?`) {
  const s = useRooms.getState();
  useLightbox.getState().close();
  useCity.getState().openEvent(null);
  if (p.personId && s.graph?.people[p.personId]) {
    usePeek.getState().set(null);
    const r = { kind: 'person' as const, id: p.personId };
    s.select(r);
    world()?.flyTo(r);
    return;
  }
  // not on your map but known to Doors: their page in the companion
  if (p.personId && !isFixture()) { usePeek.getState().set(null); usePersonView.getState().open(p.personId); return; }
  // not in your graph: their card, not a question sent on your behalf (the card offers it)
  if (s.selected) s.select(null);
  usePeek.getState().set({ personId: p.personId, name: p.name, role: p.role ?? null, at: p.at ?? null, ask });
}
