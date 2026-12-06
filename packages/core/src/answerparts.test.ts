import { describe, expect, test } from 'vitest';
import { attendeeOthers, companyLead } from './answerparts';
import { isTicketSku } from './city';
import { nicheEventMatch } from './niche';
import type { Attendee } from './citydb';

const row = (name: string) => ({ personId: name, person: { name } }) as never;
const att = (personId: string, role: Attendee['role']): Attendee => ({ personId, name: `Person ${personId}`, handle: null, url: null, role, source: 'https://luma.com/x', evidence: '' });

describe('QA 13 answer pieces', () => {
  test('S1: a company door with only outside people says so and counts them', () => {
    expect(companyLead('Shopify', { known: [], oneHop: [], outside: [row('a'), row('b'), row('c')] })).toBe('No one you know works at Shopify yet; 3 people work there, from their own public profiles.');
    expect(companyLead('Shopify', { known: [], oneHop: [], outside: [row('a')] })).toBe('No one you know works at Shopify yet; 1 person works there, from their own public profiles.');
    expect(companyLead('Stan', { known: [row('Ana Li'), row('b')], oneHop: [], outside: [row('c')] })).toBe('3 people work at Stan: 2 you know, so start with Ana Li.');
    expect(companyLead('Shopify', { known: [], oneHop: [], outside: [] })).toBe('I have no one who works at Shopify now in the public pages I have read.');
    // people who used to work there or are joining are counted apart, never as working there
    expect(companyLead('RBC', { known: [], oneHop: [], outside: [row('a'), row('b')] }, 4)).toBe('No one you know works at RBC yet; 2 people work there, from their own public profiles. 4 more people used to work there or are about to join.');
  });
  test('S2: everyone the lead counts is listed: people off the map go in a list after the people block', () => {
    const all = [att('h1', 'host'), att('h2', 'host'), att('p1', 'participant'), att('p2', 'participant'), att('p3', 'participant'), att('p4', 'participant')];
    const b = attendeeOthers(all, new Set(['h1', 'h2']), 'me', 6);
    expect(b?.type === 'list' && b.items.map((i) => i.title)).toEqual(['Person p1', 'Person p2', 'Person p3', 'Person p4']);
    expect(b && 'more' in b ? b.more : undefined).toBeUndefined();
    expect(attendeeOthers(all.slice(0, 2), new Set(['h1', 'h2']), 'me', 2)).toBeNull();
  });
  test('ticket SKUs are not events', () => {
    expect(isTicketSku('HackerX - Toronto (AI) - Employer Ticket - 12/17')).toBe(true);
    expect(isTicketSku('HackerX - Toronto (AI)')).toBe(false);
  });
  test('niche events need the niche as a whole word and a tech event type', () => {
    const robotics = { key: 'robotics', label: 'robotics', terms: ['robot', 'ros$', 'arduino'] };
    expect(nicheEventMatch(robotics, { name: 'Taking on Techno-Social Reproduction: AI, Surrogacy, Robots, and Smartphone' })).toBe(false);
    expect(nicheEventMatch(robotics, { name: 'Toronto Robotics Meetup' })).toBe(true);
    expect(nicheEventMatch(robotics, { name: 'RoboHacks', hackathon: true })).toBe(false);
    expect(nicheEventMatch(robotics, { name: 'Robot Wars Hackathon', hackathon: true })).toBe(true);
  });
});
