import { describe, expect, test } from 'vitest';
import { sentencesOf, twoSentences, hideRedacted, scrubRedacted } from './text';

describe('sentences', () => {
  test('does not cut at p.m. or decimals and keeps the start', () => {
    expect(twoSentences("HackAI starts at 6:00 p.m. and isn't on now. Second one. Third one.")).toBe("HackAI starts at 6:00 p.m. and isn't on now. Second one.");
    expect(sentencesOf('Both at SolutionHacks 2.0, and Yazan too. Next.')).toEqual(['Both at SolutionHacks 2.0, and Yazan too.', 'Next.']);
    expect(twoSentences('It ran 6 p.m. Friday. Fine.')).toBe('It ran 6 p.m. Friday. Fine.');
  });
  test('hides redacted titles', () => {
    expect(hideRedacted('Intear Oracle ([REDACTED] Hackathon)')).toBe('Intear Oracle');
  });
  test('scrubs redacted titles from a whole answer', () => {
    const a = scrubRedacted({ blocks: [{ type: 'text', text: 'Most active: Intear Oracle ([REDACTED] Hackathon); redacted explorer ([REDACTED] Hackathon).' }] });
    expect(JSON.stringify(a)).not.toMatch(/redacted\]/i);
    expect(a.blocks[0].text).toContain('Intear Oracle');
  });
});
