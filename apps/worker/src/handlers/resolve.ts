import { resolveCandidatesTimed, type Handler } from '@rooms/core';

export const resolve: Handler = async (payload, ctx) => {
  const name = String(payload.name);
  await ctx.emit('resolve', `Searching the web for "${name}" on Devpost and GitHub`);
  // Time-boxed (CANDIDATE_BUDGET_MS, 10 s): the person is waiting on this list.
  const { candidates, partial } = await resolveCandidatesTimed(name);
  return { nodes: [], next: [], summary: `Found ${candidates.length - 1} possible ${candidates.length === 2 ? 'match' : 'matches'} for ${name}${partial ? ' (search still had results coming)' : ''}`, data: { candidates, partial } };
};
