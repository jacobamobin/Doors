import type { Handler, JobKind } from '@rooms/core';

export const handlers: Partial<Record<JobKind, Handler>> = {
  noop: async (payload, ctx) => {
    await ctx.emit('noop', `noop ${JSON.stringify(payload)}`);
    return { nodes: [], next: [], summary: 'noop done' };
  },
};
