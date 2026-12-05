import { describe, expect, it } from 'vitest';
import { decideAnchor, parseLine } from './prewarm';
import type { Candidate } from './candidates';

const cand = (id: string, extra: Partial<Candidate> = {}): Candidate => ({ id, name: 'Ada Lovelace', photoUrl: null, headline: null, devpost: id.replace(/^devpost:/, ''), github: null, sources: [`https://devpost.com/${id.replace(/^devpost:/, '')}`], ...extra });
const empty: Candidate = { id: 'empty', name: 'Ada Lovelace', photoUrl: null, headline: null, devpost: null, github: null, sources: [], empty: true };

describe('prewarm anchoring rule', () => {
  it('parses name and urls, skips comments', () => {
    expect(parseLine('Ada Lovelace, https://devpost.com/ada , https://ada.dev')).toEqual({ name: 'Ada Lovelace', urls: ['https://devpost.com/ada', 'https://ada.dev'] });
    expect(parseLine('# header')).toBeNull();
    expect(parseLine('   ')).toBeNull();
  });
  it('a Devpost or GitHub URL on the line anchors without a search', () => {
    expect(decideAnchor({ urls: ['https://github.com/ada'], candidates: [], corroborated: new Set() })).toMatchObject({ status: 'anchored', github: 'ada', via: 'url' });
  });
  it('never anchors on name alone: one candidate without corroboration needs a pick', () => {
    expect(decideAnchor({ urls: [], candidates: [cand('devpost:ada'), empty], corroborated: new Set() }).status).toBe('needs_pick');
  });
  it('one corroborated candidate anchors; two candidates need a pick even if one is corroborated', () => {
    expect(decideAnchor({ urls: [], candidates: [cand('devpost:ada'), empty], corroborated: new Set(['devpost:ada']) })).toMatchObject({ status: 'anchored', devpost: 'ada' });
    expect(decideAnchor({ urls: [], candidates: [cand('devpost:ada'), cand('devpost:ada2'), empty], corroborated: new Set(['devpost:ada']) }).status).toBe('needs_pick');
  });
  it('a non-profile URL anchors only the one candidate whose sources include it', () => {
    const c = cand('devpost:ada', { sources: ['https://devpost.com/ada', 'https://ada.dev'] });
    expect(decideAnchor({ urls: ['https://ada.dev/'], candidates: [c, cand('devpost:ada2'), empty], corroborated: new Set() })).toMatchObject({ status: 'anchored', via: 'search+url' });
    expect(decideAnchor({ urls: ['https://linkedin.com/in/ada'], candidates: [c, empty], corroborated: new Set(['devpost:ada']) }).status).toBe('needs_pick');
  });
});
