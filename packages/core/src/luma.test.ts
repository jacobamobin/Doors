import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { classifyEventUrl, parseLumaEvent } from './luma';

const URL_ = 'https://luma.com/hackaistan';
const html = readFileSync(new URL('./__fixtures__/luma/hackai.html', import.meta.url), 'utf8');

describe('luma', () => {
  test('luma event', () => {
    const e = parseLumaEvent(html, URL_);
    expect(e.name).toMatch(/hackai/i);
    expect(e.startsAt).toMatch(/^2026-12-0/);
    expect(e.address).toMatch(/queens quay/i);
    expect(e.hosts.length).toBeGreaterThan(0);
    expect(e.lat).toBeCloseTo(43.64, 1);
    expect(e.lng).toBeCloseTo(-79.37, 1);
    expect(e.guests).toEqual([]);
  });
  test('page without embedded data throws a named error', () =>
    expect(() => parseLumaEvent('<html></html>', URL_)).toThrow(/luma/i));
  test('classify', () => {
    expect(classifyEventUrl('https://lu.ma/abc')!.kind).toBe('luma_event');
    expect(classifyEventUrl('https://luma.com/hackaistan')!.key).toBe('hackaistan');
    expect(classifyEventUrl('https://hackai-toronto.devpost.com/')!.kind).toBe('devpost_hackathon');
    expect(classifyEventUrl('https://example.com/meetup')!.kind).toBe('web_page');
    expect(classifyEventUrl('not a url')).toBeNull();
  });
});
