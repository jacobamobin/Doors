import { describe, expect, it } from 'vitest';
import { Frontier } from './frontier';
import { GpuLimiter, retryAfterMs } from './gpu';
import { quoteInPage, namedIn } from './agentroles';
import { CreditPacer, alreadyParsed } from './toolagent';

describe('swarm frontier', () => {
  it('orders by hop, then unread targets, then ties to the user', () => {
    const f = new Frontier();
    f.push({ role: 'profile', target: 'person:far', hop: 2 });
    f.push({ role: 'profile', target: 'person:read', hop: 1, read: true, ties: 9 });
    f.push({ role: 'profile', target: 'person:few', hop: 1, ties: 1 });
    f.push({ role: 'profile', target: 'person:many', hop: 1, ties: 5 });
    f.push({ role: 'reader', target: 'https://x/me', hop: 0 });
    expect([1, 2, 3, 4, 5].map(() => f.pop()!.target)).toEqual(['https://x/me', 'person:many', 'person:few', 'person:read', 'person:far']);
  });
  it('dedupes within a run and against work done by earlier runs', () => {
    const f = new Frontier(new Set(['reader|https://x/a']));
    expect(f.push({ role: 'reader', target: 'https://x/a', hop: 0 })).toBe(false);
    expect(f.push({ role: 'event', target: 'https://x/a', hop: 0 })).toBe(true);
    expect(f.push({ role: 'event', target: 'https://x/a', hop: 1 })).toBe(false);
    f.pop();
    expect(f.push({ role: 'event', target: 'https://x/a', hop: 0 })).toBe(false);
  });
});

describe('GPU limiter: fair share and fallback ladder', () => {
  it('one live run gets 64, several split evenly with a floor of 8', () => {
    const l = new GpuLimiter({ cap: 64 });
    l.live(1); expect(l.runWidth()).toBe(64);
    l.live(1); expect(l.runWidth()).toBe(32);
    for (let i = 0; i < 10; i++) l.live(1);
    expect(l.runWidth()).toBe(8);
  });
  it('halves on trouble (once per burst) down to 8 and recovers 8 slots per 10 s clean', () => {
    let t = 0;
    const l = new GpuLimiter({ cap: 64, now: () => t });
    l.trouble(); expect(l.width).toBe(32);
    l.trouble(); expect(l.width).toBe(32); // a burst counts once
    for (let i = 0; i < 3; i++) { t += 3000; l.trouble(); }
    expect(l.width).toBe(8);
    t += 5_000; l.ok(1000); expect(l.width).toBe(8);
    t += 5_000; l.ok(1000); expect(l.width).toBe(16);
    t += 5_000; l.ok(1000); expect(l.width).toBe(16);
    t += 10_000; l.ok(1000); expect(l.width).toBe(24);
  });
  it('never probes above the ceiling', () => {
    let t = 0;
    const l = new GpuLimiter({ cap: 128, ceiling: 64, now: () => t });
    expect(l.width).toBe(64);
    for (let i = 0; i < 20; i++) { t += 20_000; l.ok(1000); }
    expect(l.width).toBe(64);
    l.live(1); expect(l.runWidth()).toBe(64);
  });
  it('a 429/503 pauses new calls with jitter (Retry-After when given) and recovers fast; a timeout recovers slowly', () => {
    let t = 0;
    const l = new GpuLimiter({ cap: 128, ceiling: 64, now: () => t, random: () => 0.5 });
    l.trouble('HTTP 429', 2000);
    expect(l.width).toBe(32);
    expect(l.pausedUntil).toBe(2000); // 2 s x (0.5 + 0.5)
    expect(l.tryAcquire('live')).toBeNull();
    t = 2001; expect(l.tryAcquire('live')).not.toBeNull();
    t += 3000; l.ok(500); expect(l.width).toBe(40);
    t += 3000; l.ok(500); expect(l.width).toBe(48);
    expect(l.errors['429']).toBe(1);
    t += 3000; l.trouble('call timed out'); expect(l.width).toBe(24);
    t += 3000; l.ok(500); expect(l.width).toBe(24);
    t += 7000; l.ok(500); expect(l.width).toBe(32);
  });
  it('reads Retry-After in seconds or as a date', () => {
    expect(retryAfterMs('3')).toBe(3000);
    expect(retryAfterMs(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(retryAfterMs(null)).toBeNull();
  });
  it('treats a slow p95 as trouble', () => {
    let t = 10_000;
    const l = new GpuLimiter({ cap: 64, now: () => t });
    for (let i = 0; i < 10; i++) l.ok(25_000);
    expect(l.width).toBe(32);
  });
  it('batch takes no slot while a live run is going', async () => {
    const l = new GpuLimiter({ cap: 2 });
    l.live(1);
    expect(l.tryAcquire('batch')).toBeNull();
    expect(l.tryAcquire('live')).not.toBeNull();
    l.live(-1);
    expect(l.tryAcquire('batch')).not.toBeNull();
  });
});

describe('quote checks', () => {
  const page = 'Created by\n\n- [Ada Lovelace](https://devpost.com/ada)\n\nAda and   Charles Babbage built the  **Analytical Engine** together.';
  it('finds a quote on the page despite whitespace and markdown', () => {
    expect(quoteInPage('Ada and Charles Babbage built the Analytical Engine together', page)).toBe(true);
    expect(quoteInPage('Ada and Charles Babbage founded a company', page)).toBe(false);
    expect(quoteInPage('Ada', page)).toBe(false);
  });
  it('a tie quote must name the person', () => {
    expect(namedIn('Charles Babbage', 'Ada and Charles Babbage built it')).toBe(true);
    expect(namedIn('Grace Hopper', 'Ada and Charles Babbage built it')).toBe(false);
  });
});

describe('quote check evens out markdown', () => {
  const page = 'Previously, I was a Lead Machine Learning Engineer at [Apple](https://www.apple.com/), where I worked\n\n Skills\n\n- [java](https://devpost.com/software/built-with/java)\n- [c#](https://x.y/z)\n\nHosted By\n\n[Adam Chen](/user/happyadam)';
  it('finds a quote whose page has links and list markup', () => {
    expect(quoteInPage('I was a Lead Machine Learning Engineer at Apple, where I worked', page)).toBe(true);
    expect(quoteInPage('Skills\n\n- java\n- c#', page)).toBe(true);
    expect(quoteInPage('Hosted By Adam Chen', page)).toBe(true);
  });
  it('still rejects words that are not on the page', () => {
    expect(quoteInPage('a Lead Machine Learning Engineer at Google', page)).toBe(false);
    expect(quoteInPage('jav', page, 2)).toBe(false);
    expect(quoteInPage('c#', page, 2)).toBe(true);
  });
  it('skips team ties on Devpost project pages without counting them as rejections', () => {
    expect(alreadyParsed({ kind: 'tie', subject: 'A', object: 'B', quote: 'x', source: '' }, 'https://devpost.com/software/foo')).toMatch(/already read/);
    expect(alreadyParsed({ kind: 'tie', subject: 'A', object: 'B', quote: 'x', source: '' }, 'https://example.com/team')).toBeNull();
  });
});

describe('credit pacer', () => {
  it('spreads a budget to the deadline and never above the per-minute cap', () => {
    let now = 0;
    const p = new CreditPacer({ credits: 600, until: 60 * 60_000, maxPerMin: 30, burst: 20, now: () => now });
    expect(p.rate()).toBe(10); // 600 credits over 60 minutes
    let spent = 0;
    for (let s = 0; s < 600; s++) { now = s * 1000; while (p.can(2)) { p.take(2); spent += 2; } }
    // 10 minutes at 10/min plus the starting burst
    expect(spent).toBeLessThanOrEqual(10 * 10 + 20);
    expect(spent).toBeGreaterThanOrEqual(10 * 10 - 4);
    const fast = new CreditPacer({ credits: 100_000, until: 60 * 60_000, maxPerMin: 30, now: () => 0 });
    expect(fast.rate()).toBe(30);
  });
  it('counts spend by other processes on the key', () => {
    let now = 0;
    const p = new CreditPacer({ credits: 100, until: 10 * 60_000, maxPerMin: 30, burst: 20, now: () => now });
    p.sync(100);
    now = 60_000;
    expect(p.can(1)).toBe(false);
  });
});
