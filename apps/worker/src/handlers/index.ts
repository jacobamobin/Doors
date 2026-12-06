import { answerAsk, runPersonAgents, type Handler, type JobKind } from '@rooms/core';
import { devpostHackathon, devpostProfile, devpostProject } from './devpost';
import { githubProfile, githubTiesHandler, linkedinTiesHandler } from './github';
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
  github_ties: githubTiesHandler,
  linkedin_ties: linkedinTiesHandler,
  web_page: webPage,
  place_research: placeResearch,
  // A chat question for the GPU swarm (ask_swarm): up to 64 answer agents, time-boxed, quotes checked in code.
  swarm_ask: async (payload) => {
    const r = await answerAsk(String(payload.askId ?? ''), (payload.sessionId as string | null) ?? null, String(payload.question ?? ''));
    return { nodes: [], next: [], summary: '', data: r };
  },
  // A person page opened on someone no agent has read: their agents for PERSON_SWARM_SECONDS (45 s), events into that session.
  swarm_person: async (payload) => {
    const st = await runPersonAgents((payload.sessionId as string | null) ?? null, String(payload.personId ?? ''));
    return { nodes: [], next: [], summary: st ? `${st.tasks} agent tasks` : 'GPU not configured', data: st };
  },
  // Swarm and agent rows are written by the swarm itself; one only reaches the queue when the reaper reset a run that died mid-way.
  swarm_run: async () => ({ nodes: [], next: [], summary: '' }),
  ...Object.fromEntries((['reader', 'profile', 'scout', 'relationship', 'company', 'event', 'verifier', 'answer'] as const).map((r) => [`agent_${r}`, async () => ({ nodes: [], next: [], summary: '' })])),
};
