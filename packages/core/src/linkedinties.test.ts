import { describe, expect, test } from 'vitest';
import { linkedinPostTies, linkedinSlug } from './linkedinties';

const self = { slug: 'pat-lee-12ab', name: 'Pat Lee' };
const tag = (name: string, slug: string) => ({ name, link: `https://ca.linkedin.com/in/${slug}?trk=public_post-text` });

describe('LinkedIn post ties', () => {
  test('slug from any country subdomain and tracking query', () => {
    expect(linkedinSlug('https://ca.linkedin.com/in/Ana-B?trk=x')).toBe('ana-b');
    expect(linkedinSlug('https://www.linkedin.com/company/acme')).toBeNull();
  });
  test('own posts: tagged and named only; others: the author and people named in the same sentence', () => {
    const rows = [
      // Their own post under a renamed vanity URL: Ana tagged and named, Bo tagged but never named, Cy named but not tagged.
      { user_id: 'pat-lee', user_name: 'Pat Lee', url: 'https://www.linkedin.com/posts/pat-lee_1', date_posted: '2025-07-01T00:00:00Z',
        post_text: 'We won! With the help of Ana Bell, we built it. Thanks Cy Moe.', tagged_people: [tag('Ana Bell', 'ana-bell'), tag('Bo Kay', 'bokay')] },
      // Someone else's post naming Pat with Dee in one sentence; Eve is quoted later; Pat's tag uses the renamed slug.
      { user_id: 'joe-n', user_name: 'Joe N', url: 'https://www.linkedin.com/posts/joe-n_2', date_posted: '2026-11-16T00:00:00Z',
        post_text: 'Dee Ray, Pat Lee and I built this. Take it from Eve Sol: "great".', tagged_people: [tag('Dee Ray', 'dee-ray'), tag('Pat Lee', 'pat-lee'), tag('Eve Sol', 'eve-sol')] },
      // A post in their feed that does not tag them (a repost or a reaction): nothing.
      { user_id: 'zed', user_name: 'Zed', url: 'https://www.linkedin.com/posts/zed_3', post_text: 'Hello Ana Bell', tagged_people: [tag('Ana Bell', 'ana-bell')] },
      // Tags Pat but never names them: nothing.
      { user_id: 'max', user_name: 'Max', url: 'https://www.linkedin.com/posts/max_4', post_text: 'Great week.', tagged_people: [tag('Pat Lee', 'pat-lee')] },
    ];
    const { ties, own } = linkedinPostTies(rows, self);
    expect(own).toBe(1);
    expect(ties.map((t) => [t.slug, t.role])).toEqual([['ana-bell', 'named them'], ['joe-n', 'named by them'], ['dee-ray', 'named together']]);
    expect(ties[0].evidence).toContain('Pat Lee named Ana Bell in a LinkedIn post (Jul 2025)');
  });
});

test('evidence quotes only the sentence that names them', () => {
  const { ties } = linkedinPostTies([{ user_id: 'joe-n', user_name: 'Joe N', url: 'u', post_text: 'Be kind. Do not be rude. And finally, as the picture with Pat Lee shows, we laugh.', tagged_people: [tag('Pat Lee', 'pat-lee-12ab')] }], self);
  expect(ties[0].evidence).toContain('"And finally, as the picture with Pat Lee shows, we laugh."');
});
