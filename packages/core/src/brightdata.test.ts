import { describe, expect, it } from 'vitest';
import { brightPlatformOf, brightMarkdown, BrightBudget } from './brightdata';
import { siteOf, shortTitle, profilesOf } from './swarm';

describe('Bright Data profiles', () => {
  it('routes only profile urls on the three networks', () => {
    expect(brightPlatformOf('https://www.linkedin.com/in/jane-doe/')).toBe('linkedin');
    expect(brightPlatformOf('https://www.instagram.com/janedoe/')).toBe('instagram');
    expect(brightPlatformOf('https://www.instagram.com/p/abc/')).toBeNull();
    expect(brightPlatformOf('https://www.tiktok.com/@janedoe')).toBe('tiktok');
    expect(brightPlatformOf('https://www.linkedin.com/company/acme')).toBeNull();
    expect(brightPlatformOf('https://example.com/jane')).toBeNull();
  });
  it('writes only fields the scraper returned, skipping null items', () => {
    const md = brightMarkdown('linkedin', { name: 'Jane Doe', current_company: { name: 'Acme' }, education: [null, { title: 'U of T', start_year: '2022' }], about: 'Builds things.' });
    expect(md).toContain('# Jane Doe');
    expect(md).toContain('Current company: Acme');
    expect(md).toContain('- U of T, 2022');
    expect(md).not.toContain('Followers');
  });
  it('a zero budget never spends', () => { expect(new BrightBudget(0).can()).toBe(false); });
});

describe('source tiles', () => {
  it('site, domain and short titles', () => {
    expect(siteOf('https://devpost.com/software/x')).toBe('devpost');
    expect(siteOf('https://hackai.devpost.com/')).toBe('devpost');
    expect(siteOf('https://lu.ma/abc')).toBe('luma');
    expect(siteOf('https://jane.dev/about', new Set(['jane.dev']))).toBe('personal');
    expect(siteOf('https://news.example.com/a')).toBe('web');
    expect(shortTitle('Jane Doe | Devpost')).toBe('Jane Doe');
    expect(shortTitle('GitHub - jane/repo: thing')).toBe('jane/repo: thing');
  });
  it('profiles: true status per network, never read when it was not', () => {
    const p = profilesOf({ devpost: 'jane', github: null, status: 'done', dp: true, gh: false,
      profiles: [{ platform: 'linkedin', url: 'https://www.linkedin.com/in/jane/', status: 'blocked', note: 'Bright Data timed out' }] });
    expect(p.map((x) => `${x.platform}:${x.status}`)).toEqual(['devpost:recalled', 'github:not linked', 'linkedin:blocked', 'instagram:not linked', 'tiktok:not linked']);
  });
});
