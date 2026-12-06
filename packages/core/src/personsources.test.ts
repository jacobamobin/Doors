import { describe, expect, it } from 'vitest';
import { behindSignIn, linksBack, SOURCE_CREDITS } from './personsources';

describe('personal sources', () => {
  it('a sign-in wall stores nothing; a public profile with substance passes', () => {
    expect(behindSignIn('Sign in to view Jane’s full profile. Join now. Sign in', 'linkedin')).toBe(true);
    expect(behindSignIn('Instagram\n\nLog in to see photos and videos from friends.\n' + 'x '.repeat(200), 'instagram')).toBe(true);
    const li = '# Jane Doe\n\nSoftware engineer at Acme\n\n## Experience\n\nAcme, 2023 - now\n\n## Education\n\nUniversity of Toronto\n' + 'More text about projects. '.repeat(30);
    expect(behindSignIn(li, 'linkedin')).toBe(false);
  });
  it('a search hit counts only when it links back to their own handle', () => {
    expect(linksBack('see [code](https://github.com/janedoe)', ['github.com/janedoe'])).toBe(true);
    expect(linksBack('see https://github.com/janedoe2', ['github.com/janedoe'])).toBe(false);
    expect(linksBack('Jane Doe, engineer', ['github.com/janedoe'])).toBe(false);
  });
  it('the per-session Firecrawl budget is 15 credits', () => { expect(SOURCE_CREDITS).toBe(15); });
});
