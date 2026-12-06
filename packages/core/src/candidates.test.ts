import { describe, expect, test } from 'vitest';
import { profileLinks } from './candidates';

describe('a candidate\'s connected profiles', () => {
  test('Devpost and GitHub first, then every linked profile once', () => {
    expect(profileLinks('ada', 'ada-l', ['https://www.linkedin.com/in/ada/', 'https://github.com/ada-l', 'https://x.com/ada', null, 'not a link', 'https://ada.dev']))
      .toEqual(['https://devpost.com/ada', 'https://github.com/ada-l', 'https://www.linkedin.com/in/ada/', 'https://x.com/ada', 'https://ada.dev']);
  });
  test('no profiles gives an empty list, and a long list is capped', () => {
    expect(profileLinks(null, null, null)).toEqual([]);
    expect(profileLinks(null, null, Array.from({ length: 20 }, (_, i) => `https://example.com/${i}`))).toHaveLength(8);
  });
});
