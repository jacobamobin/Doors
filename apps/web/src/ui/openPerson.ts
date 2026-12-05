/** A person named on a card (a judge, a builder, someone tagged in a post): on the map if they are in your
 *  world, else ask about them. */
import { useRooms } from '@/state/store';
import { useCity } from '@/state/city';
import { world } from '@/world/instance';
import { useLightbox } from './Posts';

export function openPerson(p: { personId: string | null; name: string }, ask = `Which hackathons has ${p.name} been to?`) {
  const s = useRooms.getState();
  useLightbox.getState().close();
  useCity.getState().openEvent(null);
  if (p.personId && s.graph?.people[p.personId]) {
    const r = { kind: 'person' as const, id: p.personId };
    s.select(r);
    world()?.flyTo(r);
    return;
  }
  s.ask(ask);
}
