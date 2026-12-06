import { classifyLink } from './profiles';
import { describe, expect, it } from 'vitest';
import { brightPlatformOf, brightMarkdown, BrightBudget, brightPosts, brightSummary } from './brightdata';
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

describe('profiles: only what is tied to the person', () => {
  it('drops same-name search hits, untied profiles and LinkedIn directory pages', () => {
    const p = profilesOf({ devpost: 'maya-singh6011', github: null, status: 'done', dp: true, gh: false,
      links: [{ platform: 'linkedin', url: 'https://www.linkedin.com/in/maya-real/', stored: false }],
      profiles: [
        { platform: 'linkedin', url: 'https://www.linkedin.com/in/dir/', status: 'not attached' },
        { platform: 'linkedin', url: 'https://www.linkedin.com/in/mayasingh-mpp/', status: 'blocked', note: 'could not read' },
        { platform: 'linkedin', url: 'https://www.linkedin.com/in/maya-real/', status: 'blocked', note: 'Bright Data timed out' },
      ] });
    expect(p.filter((x) => x.url).map((x) => `${x.platform}:${x.url}:${x.status}`)).toEqual(['devpost:https://devpost.com/maya-singh6011:recalled', 'linkedin:https://www.linkedin.com/in/maya-real/:blocked']);
  });
  it('LinkedIn name-search pages are not profiles', () => {
    expect(classifyLink('https://www.linkedin.com/pub/dir/Maya/Singh')).toBeNull();
    expect(classifyLink('https://www.linkedin.com/in/dir/')).toBeNull();
    expect(classifyLink('https://ca.linkedin.com/in/maya-singh-3488761a8')?.url).toBe('https://www.linkedin.com/in/maya-singh-3488761a8/');
  });
});

describe('Bright Data X profiles and posts', () => {
  it('serves X profile urls, not X pages that are not profiles', () => {
    expect(brightPlatformOf('https://x.com/jacobmobin')).toBe('x');
    expect(brightPlatformOf('https://twitter.com/jacob_m')).toBe('x');
    expect(brightPlatformOf('https://x.com/home')).toBeNull();
    expect(brightPlatformOf('https://x.com/jacob/status/123')).toBeNull();
  });
  it('maps each network\'s posts to stored posts, skipping LinkedIn activity (what they reacted to)', () => {
    expect(brightPosts('x', { posts: [{ post_url: 'https://x.com/j/status/1', description: 'hi', date_posted: '2026-11-01T10:00:00Z', likes: 3, replies: 1, views: 50 }] }))
      .toEqual([{ url: 'https://x.com/j/status/1', text: 'hi', postedAt: '2026-11-01T10:00:00.000Z', mediaUrl: null, likes: 3, comments: 1, views: 50, kind: 'post' }]);
    const ig = brightPosts('instagram', { posts: [{ url: 'https://www.instagram.com/reel/abc/', caption: 'demo day', image_url: 'https://cdn.example/x.jpg', datetime: '2026-10-02T00:00:00Z', likes: 9, content_type: 'Video' }, null] });
    expect(ig).toHaveLength(1);
    expect(ig[0]).toMatchObject({ kind: 'reel', mediaUrl: 'https://cdn.example/x.jpg', likes: 9 });
    expect(brightPosts('linkedin', { posts: [{ link: 'https://www.linkedin.com/posts/a', title: 'We won' }], activity: [{ link: 'https://www.linkedin.com/posts/b', title: 'liked' }] }).map((p) => p.url))
      .toEqual(['https://www.linkedin.com/posts/a']);
    expect(brightPosts('tiktok', { top_videos: [{ video_url: 'https://www.tiktok.com/@a/video/1', cover_image: 'https://p16.example/c.jpg', playcount: 100, create_date: '1730000000' }] })[0])
      .toMatchObject({ kind: 'video', views: 100, postedAt: new Date(1730000000 * 1000).toISOString() });
  });
  it('summarises the profile with only the fields it states', () => {
    expect(brightSummary('x', { profile_name: 'Jacob', biography: 'builds', followers: 120, following: 80, posts_count: 40 }))
      .toEqual({ name: 'Jacob', headline: null, bio: 'builds', company: null, followers: 120, following: 80, posts: 40 });
  });
});
