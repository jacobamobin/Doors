import { describe, expect, test } from 'vitest';
import { checkDraft, codeDraft, isDraftCritique, linkClause, parseAsk, whenOf, writeGrounded, type DraftResearch } from './grounded';

/** Berto's case on 2026-12-06: he works at Aucctus and hosts MakersLounge Meetup #14 on Dec 15, which Jacob is registered for. */
const research = (o: Partial<DraftResearch> = {}): DraftResearch => ({
  today: '2026-12-06', channel: 'x',
  me: { id: 'me', name: 'Jacob Mobin', first: 'Jacob' }, to: { id: 'b', name: 'Berto Mill', first: 'Berto' }, about: null,
  ask: { kind: 'job', topic: 'Aucctus' },
  topic: { name: 'Aucctus', companyId: 'c1', recipientRole: 'Go-to-Market Lead', aboutRole: null },
  facts: [
    { id: 'f1', kind: 'recipient', text: 'Berto Mill is Go-to-Market Lead at Aucctus (stated on https://bertomill.com).', source: 'https://bertomill.com' },
    { id: 'f2', kind: 'topic', text: 'On Berto Mill\'s own page (https://bertomill.com): "Presenting Aucctus at the Innovation Roundtable"', source: 'https://bertomill.com' },
    { id: 'f3', kind: 'shared', text: 'UPCOMING event: MakersLounge Meetup #14: VideoClaw Night (Dec 15, 2026). Berto is hosting it; Jacob is registered.', source: 'https://luma.com/kzrgy9fz' },
  ],
  events: [{ name: 'MakersLounge Meetup #14: VideoClaw Night', startsAt: '2026-12-15T23:00:00.000Z', date: 'Dec 15, 2026', when: 'upcoming', recipientHosted: true, senderHosted: false, senderRegistered: true, source: 'https://luma.com/kzrgy9fz' }],
  projects: [], mutual: [], jobSource: null,
  names: ['Jacob Mobin', 'Berto Mill', 'Aucctus', 'MakersLounge Meetup #14: VideoClaw Night'],
  ...o,
});
const msg = (body: string, blurb = 'Jacob Mobin is interested in working at Aucctus.') => ({ subject: null, body, blurb });

describe('parseAsk', () => {
  test('a job at a company', () => expect(parseAsk('a job at Aucctus')).toEqual({ kind: 'job', topic: 'Aucctus' }));
  test('roles / working at', () => {
    expect(parseAsk('roles at Shopify?')).toEqual({ kind: 'job', topic: 'Shopify' });
    expect(parseAsk('working at Backboard.io')).toEqual({ kind: 'job', topic: 'Backboard.io' });
  });
  test('an intro', () => expect(parseAsk('an intro to Isabella Zhong')).toEqual({ kind: 'intro', topic: 'Isabella Zhong' }));
  test('a topic', () => expect(parseAsk('robotics')).toEqual({ kind: 'question', topic: 'robotics' }));
  test('nothing: catch up', () => expect(parseAsk(null)).toEqual({ kind: 'catchup', topic: null }));
});

describe('checkDraft', () => {
  test('a grounded draft passes', () =>
    expect(checkDraft(msg("Hey Berto, it's Jacob. Is the Aucctus team hiring? I'd love to hear what you're building there. See you at MakersLounge Meetup #14 on Dec 15."), research())).toEqual([]));
  test('the live failure: wrong company from session context, no topic', () => {
    const p = checkDraft({ subject: 'Stan: a quick question', body: "Hi Berto,\n\nWhat's it actually like working at Stan?\n\nThanks,\nJacob", blurb: 'Jacob wants to learn about working at Stan.' }, research({ channel: 'gmail' }));
    expect(p.join('\n')).toMatch(/never names Aucctus/);
    expect(p.join('\n')).toMatch(/"Stan"/);
  });
  test('an upcoming event in the past tense fails', () =>
    expect(checkDraft(msg("Hey Berto, it's Jacob. We were both at MakersLounge Meetup #14. Is Aucctus hiring?"), research()).join('\n')).toMatch(/puts MakersLounge Meetup #14 in the past/));
  test('a past event made upcoming fails', () => {
    const r = research({ events: [{ ...research().events[0], when: 'past', date: 'Nov 1, 2026' }] });
    expect(checkDraft(msg("Hey Berto, it's Jacob. See you at MakersLounge Meetup #14! Is Aucctus hiring?"), r).join('\n')).toMatch(/sound upcoming/);
  });
  test('claiming an opening without a source fails; asking passes', () => {
    expect(checkDraft(msg("Hey Berto, it's Jacob. I saw Aucctus is hiring and I'd like to apply."), research()).join('\n')).toMatch(/claims there is an opening/);
    expect(checkDraft(msg("Hey Berto, it's Jacob. Is Aucctus hiring right now?"), research())).toEqual([]);
  });
  test('meta commentary and gendered pronouns fail', () => {
    expect(checkDraft(msg("Hey Berto, it's Jacob. Is Aucctus hiring? (This draft is a starting point.)"), research()).join('\n')).toMatch(/talks about the draft/);
    expect(checkDraft(msg("Hey Berto, it's Jacob. Is Aucctus hiring? I hear he runs sales."), research()).join('\n')).toMatch(/pronoun/);
  });
  test('a shared event the graph does not have fails', () =>
    expect(checkDraft(msg("Hey Berto, it's Jacob. We met last year. Is Aucctus hiring?"), research({ events: [] })).join('\n')).toMatch(/claims a shared event/));
});

describe('writeGrounded', () => {
  const good = JSON.stringify(msg("Hey Berto, it's Jacob. Is the Aucctus team hiring? I'm registered for MakersLounge Meetup #14 on Dec 15, so see you there."));
  const bad = JSON.stringify(msg("Hey Berto, it's Jacob. What's it like working at Stan?"));
  test('rewrites once with the problems fed back', async () => {
    const seen: string[] = [];
    const r = await writeGrounded(research(), async (_s, u) => { seen.push(u); return seen.length === 1 ? bad : good; });
    expect(r.draft.source).toBe('model');
    expect(r.attempts).toBe(2);
    expect(seen[1]).toMatch(/rejected[\s\S]*Aucctus/);
  });
  test('falls back to a code draft that passes the same checks', async () => {
    const r = await writeGrounded(research(), async () => bad);
    expect(r.draft.source).toBe('template');
    expect(checkDraft(r.draft, research())).toEqual([]);
    expect(r.draft.body).toMatch(/Aucctus/);
    expect(r.draft.body).not.toMatch(/were both at/);
  });
  test('the code draft is grounded for every ask and channel', () => {
    for (const channel of ['x', 'imessage', 'linkedin', 'instagram', 'gmail'] as const) {
      expect(checkDraft(codeDraft(research({ channel })), research({ channel }))).toEqual([]);
      const catchup = research({ channel, ask: { kind: 'catchup', topic: null }, topic: null });
      expect(checkDraft(codeDraft(catchup), catchup)).toEqual([]);
    }
  });
});

test('critique of a draft is recognised', () => {
  expect(isDraftCritique('The draft tool returned a generic catch-up note that doesn\'t mention a job.')).toBe(true);
  expect(isDraftCritique('Treat it as a starting point and add your job ask before sending.')).toBe(true);
  expect(isDraftCritique('Here is a draft to Berto about working at Aucctus.')).toBe(false);
});

test('route sentences read as one clause', () => {
  expect(linkClause('you', 'Aathithya', 'Built "Bin Buddy" together')).toBe('you and Aathithya built "Bin Buddy" together');
  expect(whenOf('2026-12-15T23:00:00Z', null, Date.parse('2026-12-06T12:00:00Z'))).toBe('upcoming');
});
