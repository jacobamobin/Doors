import { describe, expect, it } from 'vitest';
import { featureMatches } from './places';

const feat = (properties: Record<string, unknown>) => ({ geometry: { coordinates: [-79.4, 43.7] }, properties });

describe('featureMatches', () => {
  it('rejects a named feature that lacks the venue words (Stan HQ is not Stan Cho)', () => {
    expect(featureMatches('Stan HQ - Toronto', feat({ name: 'Stan Cho', osm_key: 'office' }))).toBe(false);
    expect(featureMatches('Stan HQ - Toronto', feat({ name: 'Stan HQ', osm_key: 'office' }))).toBe(true);
  });
  it('requires the house number when the text has one', () => {
    expect(featureMatches('100 Queens Quay E, Toronto', feat({ housenumber: '100', street: 'Queens Quay East' }))).toBe(true);
    expect(featureMatches('100 Queens Quay E, Toronto', feat({ housenumber: '25', street: 'Queens Quay East' }))).toBe(false);
  });
  it('lets an address-only feature through', () => {
    expect(featureMatches('MaRS Discovery District', feat({ housenumber: '101', street: 'College Street' }))).toBe(true);
  });
});
