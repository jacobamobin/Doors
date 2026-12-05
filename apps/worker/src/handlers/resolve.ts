import { resolveCandidates, type Handler } from '@rooms/core';

export const resolve: Handler = async (payload, ctx) => {
  const name = String(payload.name);
  await ctx.emit('resolve', `Searching the web for "${name}" on Devpost and GitHub`);
  const candidates = await resolveCandidates(name);
  return { nodes: [], next: [], summary: `Found ${candidates.length - 1} possible ${candidates.length === 2 ? 'match' : 'matches'} for ${name}`, data: { candidates } };
};
