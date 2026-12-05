import { describe, expect, it } from 'vitest';
import { parseGalleryCards, parseHackPage, parseProjectExtra, techKey } from './hackdeep';
import { prizeName } from './hackq';

describe('deep Devpost parsers', () => {
  it('reads sponsors with tiers, prizes and the venue pin', () => {
    const p = parseHackPage(`<div class="info-with-icon"><i class="fas fa-map-marker-alt"></i><div class="info"><a href="https://maps.google.com/?q=Goodwood%2C%20ON%20L0C%201A0%2C%20Canada">Private Residence </a></div></div>
      <div id="sponsor-tiles"><h5>Gold Sponsors</h5><a href="https://a.io/"><img class="sponsor_logo_img" alt="Acme" src="//x/a.png"/></a><img class="sponsor_logo_img" alt="Bolt" src="b.png"/></div>
      <div id="prizes"><div class="prize" id="prize_1"><h6><div class="prize-title"><div>First Place</div></div></h6><div class="prize-content"><div class="prize-winners">2 winners</div><p>A trophy</p></div></div></div>`);
    expect(p.venueText).toBe('Private Residence');
    expect(p.address).toBe('Goodwood, ON L0C 1A0, Canada');
    expect(p.sponsors.map((s) => `${s.name}/${s.tier}`)).toEqual(['Acme/Gold', 'Bolt/Gold']);
    expect(p.prizes[0]).toMatchObject({ name: 'First Place', winners: 2, text: 'A trophy' });
  });
  it('reads gallery cards, awards and teams', () => {
    const { cards, hasNext } = parseGalleryCards(`<div class="gallery-item"><a class="link-to-software" href="https://devpost.com/software/plant-hopper"></a><h5>Plant Hopper</h5><p class="tagline">Water</p><img class="winner"/>
      <script type="application/ld+json">{"award":["Winner, 1st Place Prize — Hack the Valley X"]}</script>
      <div class="members"><span class="user-profile-link" data-url="https://devpost.com/eu-lee"><img alt="Eugene Lee" src="//p/a.png"/></span></div></div><a rel="next" href="?page=2"></a>`);
    expect(hasNext).toBe(true);
    expect(cards[0]).toMatchObject({ slug: 'plant-hopper', name: 'Plant Hopper', winner: true, team: [{ username: 'eu-lee', name: 'Eugene Lee' }] });
    expect(prizeName(cards[0].awards[0])).toBe('1st Place Prize');
  });
  it('reads built with and links; tech keys match across spellings', () => {
    const x = parseProjectExtra(`<div id="built-with"><ul><li><span class="cp-tag">Node.js</span></li><li><span class="cp-tag">python</span></li></ul></div><div data-role="software-urls"><a href="https://github.com/a/b">x</a></div>`);
    expect(x.builtWith).toEqual(['node.js', 'python']);
    expect(x.links[0].host).toBe('github.com');
    expect(techKey('Node.js')).toBe(techKey('nodejs'));
  });
});
