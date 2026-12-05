import { describe, expect, it } from 'vitest';
import { handleFromHit, normalizePostUrl } from './posts';

describe('normalizePostUrl', () => {
  it('reduces Instagram reels and posts to shortcode form with an embed url', () => {
    expect(normalizePostUrl('https://www.instagram.com/reel/DEf12AbCd3/?utm_source=ig_web_copy_link&igsh=abc')).toMatchObject({ url: 'https://www.instagram.com/reel/DEf12AbCd3/', embedUrl: 'https://www.instagram.com/reel/DEf12AbCd3/embed', kind: 'reel', handle: null });
    expect(normalizePostUrl('https://instagram.com/stanleybystan/p/CxYz_123ab/')).toMatchObject({ url: 'https://www.instagram.com/p/CxYz_123ab/', embedUrl: 'https://www.instagram.com/p/CxYz_123ab/embed', kind: 'post', handle: 'stanleybystan' });
  });
  it('handles the other platforms and rejects profile pages', () => {
    expect(normalizePostUrl('https://twitter.com/Jay/status/1234567890123?s=20')).toMatchObject({ platform: 'x', url: 'https://x.com/Jay/status/1234567890123', handle: 'jay' });
    expect(normalizePostUrl('https://www.tiktok.com/@stan/video/7300000000000000000?lang=en')).toMatchObject({ platform: 'tiktok', embedUrl: 'https://www.tiktok.com/embed/v2/7300000000000000000' });
    expect(normalizePostUrl('https://youtu.be/dQw4w9WgXcQ?t=3')).toMatchObject({ platform: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    expect(normalizePostUrl('https://www.instagram.com/stanleybystan/')).toBeNull();
    expect(normalizePostUrl('https://example.com/reel/abcdef')).toBeNull();
  });
  it('reads the handle from the way the result is titled', () => {
    const p = normalizePostUrl('https://www.instagram.com/reel/DEf12AbCd3/')!;
    expect(handleFromHit(p, 'Jay Chopra (@jaychopra_) on Instagram: "HackAI day one"', '')).toBe('jaychopra_');
  });
});
