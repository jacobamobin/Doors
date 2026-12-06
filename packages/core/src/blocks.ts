import { computeDoor, type DoorRow, type PathStep, type SharedHistory } from './graph';
import type { Channel, CompanyTier } from './draft';
import type { PassOut } from './streetpass';
import type { CityEvent } from './citydb';
import type { Graph, NodeRef, Person } from './types';
import type { GenBlock } from './genui';
import type { Door } from './briefing';
import type { DraftAsk } from './grounded';

// ---------------------------------------------------------------- the answer contract (front end relies on this)

export type Block =
  | { type: 'text'; text: string } // max two sentences
  | { type: 'people'; title: string; people: { personId: string; reason: string; sourceUrl: string | null }[] }
  | { type: 'intro'; personId: string; why: string; history: SharedHistory; path: PathStep[] | null }
  | { type: 'path'; toId: string; /** Start of the route when it is not the user ("how do A and B connect"). */ fromId?: string; steps: PathStep[] }
  | { type: 'event'; eventId: string; note: string | null }
  | { type: 'schedule'; title: string; items: { eventId: string; peopleIds: string[] }[] }
  | { type: 'place'; placeId: string; note: string | null }
  | { type: 'door'; door: DoorResponse } // same shape /api/door returns
  | { type: 'draft'; toId: string; aboutId: string | null; target: NodeRef | null; draft: { channel: Channel; subject: string | null; body: string; blurb: string };
      /** Additive: the shared facts the draft may cite (from the graph: projects and events you share with the recipient, and they with the target). */
      evidence?: string[];
      /** Additive: what the user asked for (a job at a company, an intro, a question), so a channel switch redrafts the same ask. */
      ask?: DraftAsk;
      /** Additive: the recipient when they are not in the user's graph (someone at a company door). */
      person?: Person }
  | { type: 'cityEvents'; title: string; events: CityEvent[] } // Toronto tech events from the city layer (not in the graph)
  | { type: 'list'; title: string; items: { title: string; subtitle: string | null; url: string | null; nodes?: NodeRef[] }[]; more?: number } // up to 8 items, `more` counts the rest
  | { type: 'posts'; eventId: string; eventName: string; posts: EventPost[] }
  | { type: 'flyTo'; ref: NodeRef }
  | { type: 'confirm'; action: 'add_event' | 'research'; label: string; payload: Record<string, unknown> }
  // composable blocks (genui.ts): stats, timeline, compare, chips, bars, callout, steps, minimap; validated before sending
  // StreetPass: people the user crossed paths with (each with where, when and how long), and optionally a short follow-up to one of them.
  | { type: 'passes'; title: string; passes: PassOut[]; followUp?: { toId: string; tier: CompanyTier; channel: Channel; subject: string | null; body: string } | null }
  // the companion's doors (briefing.ts): each with why, tier, an optional bridge, and the question that opens it
  | { type: 'doors'; doors: Door[] }
  | GenBlock;

export interface EventPost {
  url: string; embedUrl: string | null; platform: 'instagram' | 'x' | 'tiktok' | 'linkedin' | 'youtube'; author: string | null; personId: string | null; caption: string | null; postedAt: string | null; kind: 'reel' | 'post' | 'video';
  /** Accounts in the post (author first, then collaborators, tagged and @mentioned accounts); `personId` only when the handle is linked to a person by evidence. */
  mentions: { handle: string; personId: string | null; name: string | null }[];
  hashtags: string[];
  /** Our small stored preview of the post (`/api/posts/:id/thumb`), or null when there is none. */
  thumbUrl: string | null;
  likeCount: number | null;
  /** Set on a person's posts (GET /api/people/:id/posts), which span events. */
  eventId?: string;
  eventName?: string;
}
export interface Answer {
  blocks: Block[]; followUps: string[]; // up to 3 follow-ups
  /** Added on the way out (chat.ts): each person named in the answer's text, linked by id (mentions.ts rules). */
  mentions?: { name: string; id: string; kind: 'person' }[]; people?: Record<string, string>;
}
export interface Step { tool: string; label: string; nodes: NodeRef[] }

export interface DoorRowOut extends DoorRow { person: Person; viaPerson: Person | null }
export interface DoorResponse {
  target: NodeRef;
  /** The door's name when the target is not on the map (a company from the companies layer). */
  name?: string;
  known: DoorRowOut[];
  oneHop: DoorRowOut[];
  outside: DoorRowOut[];
  researching: boolean;
}

export function buildDoorResponse(g: Graph, target: NodeRef, researching: boolean): DoorResponse {
  const d = computeDoor(g, target);
  const dress = (rows: DoorRow[]): DoorRowOut[] =>
    rows.filter((r) => g.people[r.personId]).map((r) => ({ ...r, person: g.people[r.personId], viaPerson: r.via ? g.people[r.via] ?? null : null }));
  // Each person appears in exactly one tier: known beats one hop beats outside.
  const seen = new Set<string>();
  const once = (rows: DoorRowOut[]) => rows.filter((r) => (seen.has(r.personId) ? false : (seen.add(r.personId), true)));
  const known = once(dress(d.known)), oneHop = once(dress(d.oneHop)), outside = once(dress(d.outside));
  return { target, known, oneHop, outside, researching };
}

export const inGraph = (g: Graph, r: NodeRef | null | undefined): boolean =>
  !!r && (r.kind === 'person' ? r.id in g.people : r.kind === 'event' ? r.id in g.events : r.id in g.places);

/** The best source URL for a person: their strongest edge, preferring confirmed ones. */
export function bestSource(g: Graph, personId: string): string | null {
  const es = g.edges.filter((e) => (e.src.id === personId || e.dst.id === personId) && /^https?:/.test(e.sourceUrl));
  es.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.confidence - a.confidence);
  return es[0]?.sourceUrl.replace(/#here$/, '') ?? null;
}
