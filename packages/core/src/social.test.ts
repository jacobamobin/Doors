import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  displayNameMatches, extractHashtags, extractMentions, handlesInPage, instagramEmbedUrl, isPostPresence, matchHandle, normHandle,
  parseInstagramEmbed, parseInstagramMarkdown, parseLinkedInPost, parseTikTokOembed, parseXOembed, parseYouTubeOembed, presenceOf, type HandleCandidate,
} from './social';

const fx = (f: string) => readFileSync(new URL(`./__fixtures__/social/${f}`, import.meta.url), 'utf8');

describe('mentions and hashtags', () => {
  it('finds @handles but not email addresses, once each, lower-cased', () => {
    expect(extractMentions('Huge thanks to @StanForCreators and @soon.hq! Mail us at team@hack.ca. Again @stanforcreators.')).toEqual(['stanforcreators', 'soon.hq']);
    expect(extractMentions('(@maya_k) and\n@j.doe')).toEqual(['maya_k', 'j.doe']);
  });
  it('finds #hashtags, skips bare numbers and URL fragments', () => {
    expect(extractHashtags('Day 1 #HackAI #hackathon #1 https://x.com/a#frag #TorontoTech')).toEqual(['hackai', 'hackathon', 'torontotech']);
  });
  it('normalises handles from URLs and @names', () => {
    expect(normHandle('https://www.instagram.com/Jay.Chopra_/?hl=en')).toBe('jay.chopra_');
    expect(normHandle('@moringaschool')).toBe('moringaschool');
    expect(normHandle('https://www.youtube.com/@RickAstleyYT')).toBe('rickastleyyt');
    expect(normHandle('https://ca.linkedin.com/company/uoft-soon')).toBe('uoft-soon');
    expect(normHandle('https://instagram.com/p/')).toBeNull();
  });
});

describe('Instagram embed page', () => {
  it('reads author, full caption, caption mentions, hashtags, likes and the thumbnail URL from a post', () => {
    const r = parseInstagramEmbed(fx('ig-post-embed.html'));
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.author).toBe('hackaitoronto');
    expect(r.data.caption).toContain('3 Days. 60 Hackers.');
    expect(r.data.caption).toContain('#TorontoTech');
    expect(r.data.likeCount).toBe(64);
    expect(r.data.commentCount).toBe(20);
    expect(r.data.thumbUrl).toMatch(/^https:\/\//);
    expect(r.data.mentions).toEqual([{ handle: 'hackaitoronto', kind: 'author' }, { handle: 'stanforcreators', kind: 'mention' }]);
    expect(r.data.hashtags).toEqual(['torontotech', 'torontoevents', 'ai', 'hackathon']);
  });
  it('reads a reel the same way', () => {
    const r = parseInstagramEmbed(fx('ig-reel-embed.html'));
    expect(r.status).toBe('ok');
    if (r.status === 'ok') expect(r.data.author).toBe('hackaitoronto');
  });
  it('falls back to the HTML when the JSON copy is missing, and keeps collaborators from the header', () => {
    const html = `<div class="Embed"><div class="Header"><span class="UsernameText">clubone</span><span class="UsernameText">Maya.K</span></div>
      <div class="SocialProof"><a>1,204 likes</a></div><div class="Caption"><a class="CaptionUsername">clubone</a><br/><br/>Day 2 with <a href="/sam_dev/">@sam_dev</a> <a href="/explore/tags/HackAI/">#HackAI</a><div class="CaptionComments">View all</div></div>
      <img class="EmbeddedMediaImage" src="https://cdn.example/t.jpg"/></div>`;
    const r = parseInstagramEmbed(html);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.caption).toBe('Day 2 with @sam_dev #HackAI');
    expect(r.data.likeCount).toBe(1204);
    expect(r.data.mentions).toEqual([{ handle: 'clubone', kind: 'author' }, { handle: 'maya.k', kind: 'collab' }, { handle: 'sam_dev', kind: 'mention' }]);
  });
  it('reports a login wall or an app shell as blocked, never as an empty post', () => {
    expect(parseInstagramEmbed('<html><head><title>Login • Instagram</title></head><body></body></html>').status).toBe('blocked');
    expect(parseInstagramEmbed('<html><head><title>Instagram</title></head><body><div id="root"></div></body></html>').status).toBe('blocked');
  });
  it('reads the hosted scraper\'s markdown for a post page, collaborators included', () => {
    const md = '# Post by HackAI Toronto (@hackaitoronto) and Stan (@stanforcreators)\n\nDay 1 with @maya.codes 🚀\n\n#HackAI #Toronto\n\n2026-01-05 · 1.2k likes · 20 comments · 2 slides\n';
    const r = parseInstagramMarkdown(md);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data).toMatchObject({ author: 'hackaitoronto', authorName: 'HackAI Toronto', likeCount: 1200, commentCount: 20, hashtags: ['hackai', 'toronto'] });
    expect(r.data.caption).toBe('Day 1 with @maya.codes 🚀\n\n#HackAI #Toronto');
    expect(r.data.postedAt?.slice(0, 10)).toBe('2026-01-05');
    expect(r.data.mentions).toEqual([{ handle: 'hackaitoronto', kind: 'author' }, { handle: 'stanforcreators', kind: 'collab' }, { handle: 'maya.codes', kind: 'mention' }]);
    expect(parseInstagramMarkdown('Log in to see this').status).toBe('blocked');
  });
  it('builds the public embed URL for posts and reels', () => {
    expect(instagramEmbedUrl('https://www.instagram.com/p/DTIfTrSjYuV/')).toBe('https://www.instagram.com/p/DTIfTrSjYuV/embed/captioned/');
    expect(instagramEmbedUrl('https://www.instagram.com/someone/reel/DT20GK3jXbg/?igsh=x')).toBe('https://www.instagram.com/reel/DT20GK3jXbg/embed/captioned/');
  });
});

describe('oEmbed and LinkedIn', () => {
  it('reads an X post from publish.twitter.com', () => {
    const r = parseXOembed(JSON.parse(fx('x-oembed.json')));
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.author).toBe('moringaschool');
    expect(r.data.authorName).toBe('Moringa School');
    expect(r.data.caption).toContain('reimagine the future of HR');
    expect(r.data.hashtags).toContain('hackathon');
    expect(r.data.postedAt?.slice(0, 10)).toBe('2025-06-18');
  });
  it('reads a YouTube video title and channel', () => {
    const r = parseYouTubeOembed(JSON.parse(fx('youtube-oembed.json')));
    expect(r.status === 'ok' && r.data.author).toBe('rickastleyyt');
  });
  it('treats a TikTok player-only answer as nothing to add', () => {
    expect(parseTikTokOembed({ html: '<iframe></iframe>' } as never).status).toBe('blocked');
    const r = parseTikTokOembed({ title: 'Day one at #HackTheValley with @maya', author_unique_id: 'jaydev', author_name: 'Jay' });
    expect(r.status === 'ok' && r.data.mentions).toEqual([{ handle: 'jaydev', kind: 'author' }, { handle: 'maya', kind: 'mention' }]);
  });
  it('reads a public LinkedIn post', () => {
    const html = `<script type="application/ld+json">{"@type":"SocialMediaPosting","datePublished":"2026-10-12T21:06:24.406Z","articleBody":"We won at #SOONHackathon with Ana","author":{"name":"SOON","url":"https://ca.linkedin.com/company/uoft-soon"},"interactionStatistic":[{"interactionType":"http://schema.org/LikeAction","userInteractionCount":23}]}</script>
      <p data-test-id="main-feed-activity-card__commentary">We won with <a href="https://ca.linkedin.com/in/ana-li-123?trk=x">Ana Li</a></p>`;
    const r = parseLinkedInPost(html, 'https://www.linkedin.com/posts/uoft-soon_x-activity-1');
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.author).toBe('uoft-soon');
    expect(r.data.likeCount).toBe(23);
    expect(r.data.mentions).toEqual([{ handle: 'uoft-soon', kind: 'author' }, { handle: 'ana-li-123', kind: 'mention' }]);
    expect(r.data.hashtags).toEqual(['soonhackathon']);
  });
});

describe('handles on a person\'s own pages', () => {
  it('finds profile links and skips post and reserved paths', () => {
    const html = `<a href="https://www.instagram.com/maya.codes/">ig</a> <a href="https://instagram.com/p/ABCDE123/">post</a> <a href="https://twitter.com/maya_dev">x</a>
      <a href="https://www.linkedin.com/in/maya-k-12/">li</a> <a href="https://x.com/intent/tweet">share</a> {"twitter_username":"mayaK"}`;
    expect(handlesInPage(html)).toEqual([
      { platform: 'instagram', handle: 'maya.codes' }, { platform: 'x', handle: 'maya_dev' }, { platform: 'x', handle: 'mayak' }, { platform: 'linkedin', handle: 'maya-k-12' },
    ]);
  });
});

describe('handle to person', () => {
  const base = { hidden: false, devpost: null, github: null, instagram: null, x: null, linked: [] } as const;
  const cands: HandleCandidate[] = [
    { ...base, personId: 'own', name: 'Maya Kim', instagram: '@maya.codes' },
    { ...base, personId: 'linked', name: 'Sam Lee', linked: [{ platform: 'instagram', handle: 'samlee.dev', source: 'devpost.com/samlee' }] },
    { ...base, personId: 'same', name: 'Ana Li', devpost: 'anali' },
    { ...base, personId: 'hidden', name: 'Hid Den', hidden: true, instagram: 'hidden.one' },
  ];
  it('links by the person\'s own profile field or a link on their pages', () => {
    expect(matchHandle('instagram', 'maya.codes', null, cands)).toMatchObject({ personId: 'own', confidence: 0.9 });
    expect(matchHandle('instagram', '@SamLee.dev', null, cands)).toMatchObject({ personId: 'linked', confidence: 0.85, evidence: expect.stringContaining('devpost.com/samlee') });
  });
  it('links an identical username only when the post\'s display name matches too', () => {
    expect(matchHandle('instagram', 'anali', null, cands)).toBeNull();
    expect(matchHandle('instagram', 'anali', 'Someone Else', cands)).toBeNull();
    expect(matchHandle('x', 'anali', 'Ana Li 🇨🇦', cands)).toMatchObject({ personId: 'same', confidence: 0.7 });
  });
  it('never matches on a name alone, never a hidden person, and never on a tie', () => {
    expect(matchHandle('instagram', 'mayakim', 'Maya Kim', cands)).toBeNull();
    expect(matchHandle('instagram', 'hidden.one', null, cands)).toBeNull();
    const twins: HandleCandidate[] = [{ ...base, personId: 'a', name: 'A B', instagram: 'dup' }, { ...base, personId: 'b', name: 'C D', instagram: 'dup' }];
    expect(matchHandle('instagram', 'dup', null, twins)).toBeNull();
  });
  it('needs two name words for a display-name match', () => {
    expect(displayNameMatches('Ana', 'Ana')).toBe(false);
    expect(displayNameMatches('José Núñez', 'Jose Nunez')).toBe(true);
  });
});

describe('presence from posts', () => {
  it('scales confidence by how direct the tie is and marks the edge as a post', () => {
    const a = presenceOf('author', 0.9, 'HackAI'), t = presenceOf('tag', 0.9, 'HackAI'), m = presenceOf('mention', 0.7, 'HackAI');
    expect(a).toEqual({ evidence: 'Posted from HackAI', confidence: 0.77 });
    expect(t.evidence).toBe('Tagged in a post from HackAI');
    expect(m.confidence).toBeLessThan(t.confidence);
    expect(isPostPresence({ evidence: a.evidence })).toBe(true);
    expect(isPostPresence({ evidence: 'Attended HackAI' })).toBe(false);
  });
});
