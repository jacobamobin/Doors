import { describe, expect, it } from 'vitest';
import { classifyTech, inScope, parseLumaListing } from './city';

const entry = (over: Record<string, unknown> = {}) => ({
  api_id: 'evt-1', guest_count: 42, hosts: [{ api_id: 'usr-1', name: 'Jay Chopra', username: 'JayChopra', instagram_handle: 'jaychopra_' }],
  featured_guests: [{ api_id: 'usr-2', name: 'Sam Guest' }], calendar: { api_id: 'cal-1', name: 'Stan Events', location: { city: 'Toronto' } },
  event: { api_id: 'evt-1', name: 'HackAI Toronto @ StanHQ', url: 'hackaistan', start_at: '2026-12-05T01:00:00.000Z', end_at: '2026-12-07T01:00:00.000Z', visibility: 'public', show_guest_list: true,
    coordinate: { latitude: 43.6548, longitude: -79.3884 }, geo_address_info: { address: 'StanHQ', full_address: '1 King St W, Toronto', place_id: 'abc' }, location_type: 'offline', ...over },
  ...over.entry as object,
});

describe('parseLumaListing', () => {
  it('reads an event, its public hosts, count and cursor', () => {
    const { items, next } = parseLumaListing({ entries: [entry()], has_more: true, next_cursor: 'c1' });
    expect(next).toBe('c1');
    expect(items[0]).toMatchObject({ name: 'HackAI Toronto @ StanHQ', url: 'https://luma.com/hackaistan', attendeeCount: 42, lat: 43.6548, placeExternalId: 'luma:abc', calendarId: 'cal-1', virtual: false });
    expect(items[0].hosts[0]).toMatchObject({ name: 'Jay Chopra', url: 'https://luma.com/user/JayChopra' });
    expect(items[0].featuredGuests.map((g) => g.name)).toEqual(['Sam Guest']);
  });
  it('keeps no guests when the guest list is hidden, drops private events, and ends without a cursor', () => {
    const { items, next } = parseLumaListing({ entries: [entry({ show_guest_list: false }), entry({ visibility: 'private', url: 'x' })], has_more: false });
    expect(items).toHaveLength(1);
    expect(items[0].featuredGuests).toEqual([]);
    expect(next).toBeNull();
  });
});

describe('scope and tech rule', () => {
  it('keeps Toronto and Waterloo, drops Montreal', () => {
    expect(inScope(43.65, -79.38)).toBe(true);
    expect(inScope(43.47, -80.52)).toBe(true);
    expect(inScope(45.5, -73.57)).toBe(false);
  });
  it('decides the clear cases cheaply', () => {
    expect(classifyTech({ name: 'LLM Night', calendarName: null, calendarDesc: null })).toBe('tech');
    expect(classifyTech({ name: 'Sunday Run Club', calendarName: null, calendarDesc: null })).toBe('no');
    expect(classifyTech({ name: 'Evening Social', calendarName: null, calendarDesc: null })).toBe('unclear');
  });
});

import { isHackathon, isJunkTitle, keepArea, areaOf } from './city';
import { isAllDay, torontoDateTime } from './cityq';
import { dedupePosts } from './posts';
import { liveEvidence } from './db';

describe('QA round 7 rules', () => {
  it('hackathon tag is title or Devpost, and a hacknight is not one', () => {
    expect(isHackathon('BearHacks 2027', null)).toBe(true);
    expect(isHackathon('Antler x Medina: Harness Hackathon & Recruiting Event')).toBe(true);
    expect(isHackathon('GDG McMaster Mac-a-Thon 2026')).toBe(true);
    expect(isHackathon('CivicTechWR Hacknight')).toBe(false);
    expect(isHackathon('Founders Hack Night')).toBe(false);
    expect(isHackathon('Anything', 'devpost')).toBe(true);
  });
  it('junk titles', () => {
    expect(isJunkTitle('NOT DeerHacks V (OLD DEVPOST; DO NOT USE)')).toBe(true);
    expect(isJunkTitle('DO NOT USE THIS REGISTRATION')).toBe(true);
    expect(isJunkTitle('Software Testing Meetup')).toBe(false);
  });
  it('beyond 45 km only hackathons stay', () => {
    expect(keepArea(43.47, -80.52, false)).toBe(false);
    expect(keepArea(43.47, -80.52, true)).toBe(true);
    expect(keepArea(43.65, -79.38, false)).toBe(true);
    expect(areaOf(43.47, -80.52)).toBe('Waterloo region');
    expect(areaOf(43.65, -79.38)).toBeNull();
  });
  it('all day listings', () => {
    expect(isAllDay('2027-04-23T04:00:00Z', null)).toBe(true);
    expect(isAllDay('2026-12-05T15:00:00Z', null)).toBe(false);
    expect(torontoDateTime('2027-04-23T04:00:00Z')).toBe('Apr 23, 2027 (all day)');
    expect(torontoDateTime('2026-12-05T23:00:00Z')).toMatch(/6:00/);
  });
  it('duplicate posts', () => {
    const rows = [
      { url: 'https://www.instagram.com/reel/AbCdEf123/', author: 'a', caption: 'HackAI Toronto weekend recap with the whole team' },
      { url: 'https://www.instagram.com/p/AbCdEf123/', author: 'b', caption: 'x' },
      { url: 'https://www.instagram.com/reel/ZZZZZ99999/', author: 'a', caption: 'hackai toronto weekend recap with the whole team!' },
      { url: 'https://www.instagram.com/reel/Other55555/', author: 'a', caption: 'something else entirely different here' },
    ];
    expect(dedupePosts(rows).keep.length).toBe(2);
  });
  it('evidence wording follows the clock', () => {
    const ev = (s: number, e: number) => ({ id: 'E', name: 'HackAI', kind: 'hackathon' as const, url: '', startsAt: new Date(s).toISOString(), endsAt: new Date(e).toISOString(), lat: null, lng: null, placeId: null });
    const edge = (evidence: string) => ({ id: '1', src: { kind: 'person' as const, id: 'me' }, dst: { kind: 'event' as const, id: 'E' }, kind: 'attended' as const, evidence, sourceUrl: '', confidence: 1, confirmed: false });
    const now = 1_000_000_000_000, H = 3600_000;
    expect(liveEvidence(edge('Registered on Luma'), ev(now + H, now + 5 * H), 'me', now).evidence).toBe("You're registered");
    expect(liveEvidence(edge('Registered on Luma'), ev(now - H, now + 5 * H), 'me', now).evidence).toBe("On now · you're registered");
    expect(liveEvidence(edge('Registered on Luma'), ev(now - 9 * H, now - 5 * H), 'me', now).evidence).toBe('Registered on Luma');
    expect(liveEvidence(edge("You're here now"), ev(now - H, now + 5 * H), 'me', now).evidence).toBe("You're here now");
  });
});
