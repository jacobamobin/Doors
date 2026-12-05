import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseDevpostGallery, parseDevpostHackathon, parseDevpostProfile, parseDevpostProject } from './devpost';

const read = (f: string) => readFileSync(new URL(`./__fixtures__/devpost/${f}`, import.meta.url), 'utf8');

describe('devpost parsers', () => {
  test('profile', () => {
    const p = parseDevpostProfile(read('jacob-profile.html'), 'jacobamobin');
    expect(p.username).toBe('jacobamobin');
    expect(p.name).toBe('Jacob Mobin');
    expect(p.projectSlugs.length).toBeGreaterThanOrEqual(4);
    expect(p.github).toBe('jacobamobin');
    expect(p.photoUrl).toMatch(/^https:/);
  });
  test('project lists its team, including the profile owner', () => {
    const pr = parseDevpostProject(read('project.html'), 'pocket-gpt');
    expect(pr.teammates.map((t) => t.username)).toContain('jacobamobin');
    expect(pr.teammates.map((t) => t.username)).toContain('ethanchac');
    expect(pr.title).toBe('Pocket GPT');
    expect(pr.hackathons).toEqual([{ subdomain: 'ctrl-hack-del-2', name: 'CTRL+HACK+DEL 2.0' }]);
  });
  test('hackathon', () => {
    const h = parseDevpostHackathon(read('hackathon.html'), 'hackai-toronto');
    expect(h.name).toMatch(/hack ?ai/i);
    expect(h.startsAt).toMatch(/^2026-12-05/);
    expect(h.location).toMatch(/queens quay/i);
  });
  test('gallery', () => {
    const g = parseDevpostGallery(read('gallery.html'));
    expect(g.projectSlugs.length).toBeGreaterThan(0);
    expect(g.hasNext).toBe(true);
  });
  test('an empty gallery is empty, not an error', () =>
    expect(parseDevpostGallery(read('gallery-empty.html')).projectSlugs).toEqual([]));
  test('unrecognised html throws a named error, not garbage', () => {
    const junk = '<html><body>Just a moment...</body></html>';
    expect(() => parseDevpostProfile(junk, 'x')).toThrow(/devpost profile/i);
    expect(() => parseDevpostProject(junk, 'x')).toThrow(/devpost project/i);
    expect(() => parseDevpostHackathon(junk, 'x')).toThrow(/devpost hackathon/i);
  });
});
