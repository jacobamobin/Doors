import { describe, expect, it } from 'vitest';
import { tierFor } from './person';
import { maskEmail, normaliseEmail } from './accounts';

describe('person tier is relative to the viewer', () => {
  const mates = [{ id: 'b', name: 'Bea', evidence: 'Built Foo together', sourceUrl: 'https://devpost.com/software/foo' }];
  it('self, known, one hop, outside', () => {
    expect(tierFor({ personId: 'me', meId: 'me', known: new Map(), teammatesOfPerson: [] }).tier).toBe('self');
    expect(tierFor({ personId: 'p', meId: 'me', known: new Map([['p', 'Teammate on Foo']]), teammatesOfPerson: [] })).toMatchObject({ tier: 'known', evidence: [{ text: 'Teammate on Foo' }] });
    const hop = tierFor({ personId: 'p', meId: 'me', known: new Map([['b', 'x']]), teammatesOfPerson: mates });
    expect(hop).toMatchObject({ tier: 'oneHop', via: [{ id: 'b', name: 'Bea' }], evidence: [{ text: 'Built Foo together', url: 'https://devpost.com/software/foo' }] });
    expect(tierFor({ personId: 'p', meId: 'me', known: new Map(), teammatesOfPerson: mates }).tier).toBe('outside');
  });
  it('the same person has a different tier for a different viewer', () => {
    const known = new Map([['b', 'x']]);
    expect(tierFor({ personId: 'p', meId: 'me', known, teammatesOfPerson: mates }).tier).toBe('oneHop');
    expect(tierFor({ personId: 'p', meId: 'p', known, teammatesOfPerson: mates }).tier).toBe('self');
    expect(tierFor({ personId: 'p', meId: 'other', known: new Map(), teammatesOfPerson: mates }).tier).toBe('outside');
  });
});

describe('person detail shape', () => {
  it.skipIf(!process.env.DATABASE_URL || !process.env.TEST_SESSION_ID)('has every field the UI reads', async () => {
    const { personDetail } = await import('./person');
    const { sql } = await import('./sql');
    const [s] = await sql()`select person_id from sessions where id = ${process.env.TEST_SESSION_ID!}`;
    const d = await personDetail(process.env.TEST_SESSION_ID!, s.person_id);
    expect(Object.keys(d!).sort()).toEqual(['events', 'freshness', 'people', 'person', 'projects', 'revision', 'roles', 'schools', 'socials', 'sources', 'toViewer']);
    expect(Object.keys(d!.person).sort()).toEqual(['headline', 'id', 'location', 'name', 'photo', 'sample', 'tags']);
    expect(Object.keys(d!.toViewer).sort()).toEqual(['evidence', 'mutualPeople', 'sharedEvents', 'tier', 'via']);
    expect(d!.toViewer.tier).toBe('self');
    for (const s of d!.socials) if (s.sourceId) expect(d!.sources.some((x) => x.id === s.sourceId)).toBe(true);
  });
});

describe('accounts', () => {
  it('normalises and validates email, and only ever shows it masked', () => {
    expect(normaliseEmail('  Jane.Doe@Example.COM ')).toBe('jane.doe@example.com');
    for (const bad of ['', 'no-at', 'a@b', 'a b@c.com', 'x@y..com', 42, null]) expect(normaliseEmail(bad)).toBeNull();
    expect(maskEmail('jane.doe@example.com')).toBe('j***@e***.com');
  });
});
