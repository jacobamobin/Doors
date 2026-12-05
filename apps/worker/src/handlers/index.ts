import type { Handler, JobKind } from '@rooms/core';
import { devpostHackathon, devpostProfile, devpostProject } from './devpost';
import { githubProfile } from './github';
import { lumaEvent } from './luma';
import { placeResearch } from './place';
import { resolve } from './resolve';
import { webPage } from './webpage';

export const handlers: Partial<Record<JobKind, Handler>> = {
  noop: async (payload, ctx) => {
    await ctx.emit('noop', `noop ${JSON.stringify(payload)}`);
    return { nodes: [], next: [], summary: 'noop done' };
  },
  resolve_candidates: resolve,
  devpost_profile: devpostProfile,
  devpost_project: devpostProject,
  devpost_hackathon: devpostHackathon,
  luma_event: lumaEvent,
  github_profile: githubProfile,
  web_page: webPage,
  place_research: placeResearch,
};
