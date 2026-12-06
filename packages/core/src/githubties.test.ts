import { describe, expect, test } from 'vitest';
import { collectGithubTies } from './githubties';
import { knowsWhy } from './graph';
import type { Graph } from './types';

describe('GitHub ties', () => {
  test('shared small repo > mutual follow > small org; one-way follows kept apart; big repos and bots ignored', async () => {
    const api: Record<string, unknown> = {
      '/users/me/repos?type=owner&sort=pushed&per_page=100': [{ full_name: 'me/app', fork: false }, { full_name: 'me/fork', fork: true }],
      '/users/me/events/public?per_page=100': [{ type: 'PushEvent', repo: { name: 'big/repo' } }],
      '/repos/me/app/contributors?per_page=31': [{ login: 'me' }, { login: 'ana' }, { login: 'dependabot[bot]', type: 'Bot' }],
      '/repos/big/repo/contributors?per_page=31': Array.from({ length: 31 }, (_, i) => ({ login: i ? `u${i}` : 'me' })),
      '/users/me/followers?per_page=100': [{ login: 'bo' }, { login: 'cy' }, { login: 'ana' }],
      '/users/me/following?per_page=100': [{ login: 'bo' }, { login: 'famous' }],
      '/users/me/orgs': [{ login: 'club' }],
      '/orgs/club/public_members?per_page=51': [{ login: 'me' }, { login: 'dee' }],
    };
    const t = await collectGithubTies('me', async (p) => api[p] ?? null);
    expect(Object.fromEntries([...t].map(([k, v]) => [k, v.kind]))).toEqual({ ana: 'collaborator', bo: 'mutual_follow', cy: 'follows', famous: 'follows', dee: 'same_org' });
  });
  test('a GitHub tie makes someone known; a one-way follow does not', () => {
    const p = (id: string) => ({ id, name: id }) as never;
    const e = (dst: string, kind: string) => ({ id: dst, src: { kind: 'person', id: 'me' }, dst: { kind: 'person', id: dst }, kind, evidence: `${kind} ${dst}`, sourceUrl: '', confidence: 0.8, confirmed: false }) as never;
    const g = { meId: 'me', people: { me: p('me'), a: p('a'), b: p('b') }, events: {}, places: {}, edges: [e('a', 'collaborator'), e('b', 'follows')] } as unknown as Graph;
    const k = knowsWhy(g);
    expect(k.get('a')).toBe('collaborator a');
    expect(k.has('b')).toBe(false);
  });
});
