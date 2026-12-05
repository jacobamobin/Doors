/**
 * The typed answer contract for /api/chat. A local copy until `@rooms/core` exports blocks.ts;
 * keep the shapes identical so the swap is an import change.
 */
import type { NodeRef, Person } from '@rooms/core';
import type { DoorRow, PathStep, SharedHistory } from '@rooms/core/src/graph';
import type { Channel } from './draft';

export type DoorResponseRow = DoorRow & { person?: Person; viaPerson?: Person | null };
export interface DoorResponse {
  target: NodeRef;
  known: DoorResponseRow[];
  oneHop: DoorResponseRow[];
  outside: DoorResponseRow[];
  researching: boolean;
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'people'; title: string; people: { personId: string; reason: string; sourceUrl: string | null }[] }
  | { type: 'intro'; personId: string; why: string; history: SharedHistory; path: PathStep[] | null }
  | { type: 'path'; toId: string; steps: PathStep[] }
  | { type: 'event'; eventId: string; note: string | null }
  | { type: 'schedule'; title: string; items: { eventId: string; peopleIds: string[] }[] }
  | { type: 'place'; placeId: string; note: string | null }
  | { type: 'door'; door: DoorResponse }
  | { type: 'draft'; toId: string; aboutId: string | null; target: NodeRef | null; draft: { channel: Channel; subject: string | null; body: string; blurb: string } }
  | { type: 'flyTo'; ref: NodeRef }
  | { type: 'confirm'; action: 'add_event' | 'research'; label: string; payload: Record<string, unknown> };

export interface ChatAnswer {
  blocks: Block[];
  followUps: string[];
}
export interface Step {
  tool: string;
  label: string;
  nodes: NodeRef[];
}

export interface ChatHandlers {
  step(s: Step): void;
  answer(a: ChatAnswer): void;
  done(): void;
  error(e: unknown): void;
}
