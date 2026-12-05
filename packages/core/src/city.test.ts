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
