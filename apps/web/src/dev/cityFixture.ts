/**
 * A stand-in for the city routes while the data side builds them (`?cityfix=1`): a year of Toronto
 * tech events at real venues, plus a few posts. Deterministic, so screenshots compare.
 */
import type { CityEvent, Post } from '@/state/city';

const VENUES: [string, number, number][] = [
  ['Stan HQ, 100 Queens Quay E', 43.6435, -79.369],
  ['MaRS Discovery District', 43.6599, -79.3884],
  ['Bahen Centre, University of Toronto', 43.6597, -79.3972],
  ['Myhal Centre, University of Toronto', 43.6609, -79.3966],
  ['DMZ, Toronto Metropolitan University', 43.6577, -79.3788],
  ['Shopify Toronto', 43.6447, -79.3949],
  ['Google Toronto', 43.6503, -79.3592],
  ['Microsoft Reactor Toronto', 43.6488, -79.3817],
  ['Wealthsimple Office', 43.6497, -79.3964],
  ['Communitech Toronto Hub', 43.6455, -79.3953],
  ['OneEleven', 43.6453, -79.3958],
  ['Ryerson Sandbox', 43.6584, -79.3787],
  ['Centre for Social Innovation', 43.6485, -79.3978],
  ['Union Station Hall', 43.6453, -79.3806],
  ['Metro Toronto Convention Centre', 43.6431, -79.3863],
  ['Enercare Centre', 43.6352, -79.4172],
  ['Evergreen Brick Works', 43.6846, -79.3653],
  ['Toronto Public Library, Reference', 43.6717, -79.3870],
  ['Fort York Library', 43.6417, -79.4005],
  ['Royal Ontario Museum', 43.6677, -79.3948],
  ['OCAD University', 43.6532, -79.3914],
  ['George Brown Waterfront', 43.6440, -79.3655],
  ['York University Lassonde', 43.7735, -79.5019],
  ['UTSC Highland Hall', 43.7844, -79.1859],
  ['UTM Innovation Complex', 43.5479, -79.6626],
  ['Humber Polytechnic', 43.7286, -79.6066],
  ['Seneca Newnham', 43.7955, -79.3496],
  ['Liberty Village Hub', 43.6385, -79.4210],
  ['The Rec Room Roundhouse', 43.6410, -79.3858],
  ['Distillery District Hall', 43.6503, -79.3596],
  ['Ace Hotel Toronto', 43.6458, -79.4002],
  ['Spadina Studio', 43.6487, -79.3955],
  ['King West Loft', 43.6445, -79.4028],
  ['Yonge-Eglinton Centre', 43.7066, -79.3984],
  ['North York Civic Centre', 43.7678, -79.4141],
  ['Vector Institute', 43.6596, -79.3880],
  ['Creative Destruction Lab', 43.6643, -79.3983],
  ['Velocity Toronto Pop-up', 43.6470, -79.3893],
];

const HACKS = ['HackAI Toronto', 'Hack the North Toronto Pre-Event', 'NewHacks', 'UofTHacks', 'DeltaHacks Toronto Mixer', 'Hack the Valley', 'TOHacks', 'GenAI Genesis', 'CTRL+HACK+DEL', 'SOON Hackathon', 'Sheridan Datathon', 'Elle Hacks', 'Fintech Hack Night', 'Climate Buildathon', 'Hack4Health'];
const MEETS = ['AI Tinkerers Toronto', 'Toronto Founders Night', 'Python Toronto', 'TorontoJS', 'Toronto Machine Learning Society', 'Product Hunt Toronto', 'Women in AI Toronto', 'Web3 Toronto', 'Toronto Rust Meetup', 'Devs & Drinks', 'Startup Grind Toronto', 'Data Science Toronto', 'LLM Builders', 'Design + Dev Mixer', 'Indie Hackers Toronto'];
const WORKS = ['Intro to RAG Workshop', 'Ship an Agent in a Day', 'Figma to Code Bootcamp', 'GPU Office Hours', 'Fine-tuning Workshop', 'Pitch Practice', 'Kubernetes 101', 'Prompting Clinic', 'Swift Workshop', 'Data Viz Workshop'];
const HOSTS = ['Stan', 'MaRS', 'Shopify Devs', 'AI Tinkerers', 'Hack Club Toronto', 'UofT Hacks Team', 'Vector Institute', 'TMU DMZ', 'Major League Hacking', 'Luma Toronto'];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

let cache: { day: number; list: CityEvent[] } | null = null;

export function cityEvents(now = Date.now()): CityEvent[] {
  const day = Math.floor(now / 864e5);
  if (cache?.day === day) return cache.list;
  const r = rng(7);
  const out: CityEvent[] = [];
  const DAY = 864e5;
  const start = now - 365 * DAY, end = now + 120 * DAY;
  for (let i = 0; i < 640; i++) {
    const t = start + r() * (end - start);
    const k = r();
    const kind = k < 0.18 ? 'hackathon' : k < 0.72 ? 'meetup' : 'workshop';
    const base = kind === 'hackathon' ? HACKS : kind === 'meetup' ? MEETS : WORKS;
    const name = base[Math.floor(r() * base.length)] + (kind === 'hackathon' ? ` ${new Date(t).getFullYear()}` : '');
    const v = VENUES[Math.min(VENUES.length - 1, Math.floor((r() ** 1.6) * VENUES.length))];
    const nov = r() < 0.04;
    const startsAt = new Date(Math.round(t / 1800e3) * 1800e3);
    startsAt.setHours(kind === 'hackathon' ? 9 : 18, kind === 'hackathon' ? 0 : 30);
    const dur = kind === 'hackathon' ? 36 * 3600e3 : 3 * 3600e3;
    const id = `cfx-${i}`;
    out.push({
      id,
      name,
      startsAt: startsAt.toISOString(),
      endsAt: r() < 0.9 ? new Date(startsAt.getTime() + dur).toISOString() : null,
      lat: nov ? null : v[1],
      lng: nov ? null : v[2],
      placeName: nov ? null : v[0],
      url: r() < 0.7 ? `https://luma.com/cfx${i}` : `https://devpost.com/cfx${i}`,
      source: r() < 0.7 ? 'luma' : 'devpost',
      hosts: [{ name: HOSTS[Math.floor(r() * HOSTS.length)], url: null }, ...(r() < 0.3 ? [{ name: HOSTS[Math.floor(r() * HOSTS.length)], url: null }] : [])],
      attendeeCount: r() < 0.7 ? Math.round(20 + r() * (kind === 'hackathon' ? 400 : 160)) : null,
      tags: [kind, ...(r() < 0.5 ? ['ai'] : []), ...(r() < 0.2 ? ['students'] : [])],
      postCount: r() < 0.12 ? 1 + Math.floor(r() * 9) : 0,
      mine: false,
    });
  }
  // the hackathon on right now, at Stan, with posts
  const hk = new Date(now - 6 * 3600e3);
  out.push({
    id: 'cfx-hackai', name: 'HackAI Toronto @ StanHQ', startsAt: hk.toISOString(), endsAt: new Date(hk.getTime() + 48 * 3600e3).toISOString(),
    lat: 43.6435, lng: -79.369, placeName: 'Stan HQ, 100 Queens Quay E', url: 'https://luma.com/hackaistan', source: 'luma',
    hosts: [{ name: 'Stan', url: 'https://stan.store' }, { name: 'AI Tinkerers', url: null }], attendeeCount: 60, tags: ['hackathon', 'ai'], postCount: 7, mine: false,
  });
  out.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  cache = { day, list: out };
  return out;
}

const CAPS = [
  'Day one at HackAI, 60 builders and a lot of coffee',
  'Our team demo: an agent that books your study rooms',
  'Midnight pizza run, still shipping',
  'Judges walking the floor right now',
  'We placed! Thank you Stan for hosting',
  'Behind the scenes of the opening ceremony',
  'Pair programming on the waterfront',
  'Final pitch, 3 minutes, no slides',
  'The view from Stan HQ never gets old',
];
const AUTHORS = ['@aathithya.dev', '@kaisong', '@isabella.builds', '@ryushen', '@stan.hq', '@hackai.to', '@mohammed.e', '@davidvu', '@ishani.t'];

export function postsFor(eventId: string): Post[] {
  const ev = cityEvents().find((e) => e.id === eventId);
  const n = eventId === 'cfx-hackai' ? 7 : ev?.postCount ?? 3;
  const r = rng(eventId.length * 97 + n);
  const out: Post[] = [];
  for (let i = 0; i < n; i++) {
    const k = r();
    const platform: Post['platform'] = k < 0.62 ? 'instagram' : k < 0.78 ? 'x' : k < 0.88 ? 'linkedin' : k < 0.95 ? 'tiktok' : 'youtube';
    const kind: Post['kind'] = platform === 'instagram' ? (r() < 0.75 ? 'reel' : 'post') : platform === 'youtube' || platform === 'tiktok' ? 'video' : 'post';
    const code = `Cfx${eventId.replace(/\W/g, '')}${i}`;
    const url = platform === 'instagram' ? `https://www.instagram.com/${kind === 'reel' ? 'reel' : 'p'}/${code}/` : platform === 'x' ? `https://x.com/i/status/18${i}0000000000000` : platform === 'linkedin' ? `https://www.linkedin.com/feed/update/urn:li:activity:7${i}000000000000/` : platform === 'tiktok' ? `https://www.tiktok.com/@x/video/7${i}00000000000000` : `https://www.youtube.com/watch?v=cfx${i}`;
    out.push({
      url,
      embedUrl: platform === 'instagram' ? `${url}embed/` : platform === 'youtube' ? `https://www.youtube.com/embed/cfx${i}` : null,
      platform,
      author: AUTHORS[Math.floor(r() * AUTHORS.length)],
      personId: null,
      caption: CAPS[Math.floor(r() * CAPS.length)],
      postedAt: new Date(Date.now() - i * 5400e3).toISOString(),
      kind,
    });
  }
  return out;
}
