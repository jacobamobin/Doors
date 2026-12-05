'use client';
/** Answer blocks for the city: a strip of posts from an event, and a list of city events. The data
 *  side may send these before the typed contract knows them, so both read their input defensively. */
import { useEffect } from 'react';
import { useRooms } from '@/state/store';
import { timeOf, useCity, type CityEvent, type Post } from '@/state/city';
import { world } from '@/world/instance';
import { PostStrip } from '@/ui/Posts';

export function PostsBlock({ block }: { block: object }) {
  const b = block as { eventId?: string; eventName?: string; posts?: Post[] };
  const g = useRooms((s) => s.graph);
  const posts = Array.isArray(b.posts) ? b.posts.filter((p) => p && typeof p.url === 'string') : [];
  const name = b.eventName ?? (b.eventId ? g?.events[b.eventId]?.name : null);
  const cover = useCity((s) => (b.eventId ? s.events.find((e) => e.id === b.eventId)?.coverUrl : null)) ?? (b.eventId ? g?.events[b.eventId]?.coverUrl : null) ?? null;
  if (!posts.length) return <div className="sub" style={{ marginTop: 8 }}>No public posts found{name ? ` from ${name}` : ''} yet.</div>;
  return (
    <div className="posts in-answer">
      <div className="sect">{name ? `Posts from ${name}` : 'Posts'} · {posts.length}</div>
      <PostStrip posts={posts} cover={cover} />
    </div>
  );
}

export function CityBlock({ block }: { block: object }) {
  const b = block as { title?: string; events?: CityEvent[]; eventIds?: string[] };
  const all = useCity((s) => s.events);
  const load = useCity((s) => s.load);
  useEffect(() => { if (b.eventIds?.length) void load(); }, [b.eventIds, load]);
  const list: CityEvent[] = (Array.isArray(b.events) ? b.events : (b.eventIds ?? []).map((id) => all.find((e) => e.id === id)).filter((e): e is CityEvent => !!e)).filter((e) => typeof e.startsAt === 'string');
  if (!list.length) return null;
  const open = (e: CityEvent) => {
    const c = useCity.getState();
    if (!c.on) c.setOn(true);
    if (!c.events.some((x) => x.id === e.id)) useCity.setState({ events: [...c.events, e].sort((x, y) => x.startsAt.localeCompare(y.startsAt)) });
    c.openEvent(e);
    setTimeout(() => world()?.flyToCity(e.id, undefined, e), 60);
  };
  return (
    <div className="c-city comp">
      {b.title && <div className="sect">{b.title}</div>}
      {list.slice(0, 12).map((e) => (
        <button key={e.id} className="ag" onClick={() => open(e)}>
          <span className="ag-t"><b>{new Date(e.startsAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}</b>{new Date(e.startsAt).toLocaleDateString('en-CA', { weekday: 'short' })} · {timeOf(e)}</span>
          <span className="ag-bd"><b>{e.name}</b><small>{e.placeName ?? 'Venue to be announced'}{e.area ? ` · ${e.area}` : ''}{e.attendeeCount != null ? ` · ${e.attendeeCount} ${e.countLabel ?? 'going'}` : ''}</small></span>
        </button>
      ))}
    </div>
  );
}
