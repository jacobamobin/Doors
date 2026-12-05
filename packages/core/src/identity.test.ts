import { describe, expect, test } from 'vitest';
import { mergePerson, strongKeys } from './identity';
import type { Person } from './types';

const p: Person = { id: 'p1', name: 'Priya K', photoUrl: null, headline: null, devpost: 'priyak', github: null, lumaId: null,
  x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 0.9, hidden: false };

describe('identity', () => {
  test('same name, different Devpost, stays two people', () => {
    const a = mergePerson(null, { name: 'Alex Chen', devpost: 'alexc' });
    expect(strongKeys(a).some((k) => strongKeys({ name: 'Alex Chen', devpost: 'achen2' }).includes(k))).toBe(false);
  });
  test('strong keys are lowercased and prefixed', () =>
    expect(strongKeys({ devpost: 'AlexC', github: 'AC', lumaId: 'usr-1' })).toEqual(['devpost:alexc', 'github:ac', 'luma:usr-1']));
  test('a name alone has no strong key', () => expect(strongKeys({ name: 'Alex Chen' })).toEqual([]));
  test('hidden survives a re-crawl', () =>
    expect(mergePerson({ ...p, hidden: true }, { name: p.name, hidden: false, headline: 'new' }).hidden).toBe(true));
  test('merge fills blanks, keeps set fields', () => {
    const m = mergePerson({ ...p, github: null, headline: 'old' }, { github: 'pk', headline: 'new' });
    expect(m.github).toBe('pk');
    expect(m.headline).toBe('old');
  });
  test('merge keeps the higher confidence', () => {
    expect(mergePerson({ ...p, confidence: 0.9 }, { confidence: 0.5 }).confidence).toBe(0.9);
    expect(mergePerson({ ...p, confidence: 0.5 }, { confidence: 0.95 }).confidence).toBe(0.95);
  });
  test('new person from nothing gets defaults', () => {
    const m = mergePerson(null, { name: 'Zed' });
    expect(m).toMatchObject({ name: 'Zed', confidence: 0.5, hidden: false, devpost: null });
  });
});

import { tidyName } from './identity';
describe('tidyName', () => {
  test('derives first names from usernames and title-cases', () => {
    expect(tidyName('isabellazhong Zhong', 'isabellazhong')).toBe('Isabella Zhong');
    expect(tidyName('yazanthvick Vickneswaran', 'yazanthvick')).toBe('Yazanth Vickneswaran');
    expect(tidyName('ethanchac cha', 'ethanchac')).toBe('Ethan Chac');
    expect(tidyName('david chen', 'dchen')).toBe('David Chen');
    expect(tidyName('Jacob Mobin', 'jacobamobin')).toBe('Jacob Mobin');
    expect(tidyName('Gioia de Leonardis', null)).toBe('Gioia de Leonardis');
  });
});
