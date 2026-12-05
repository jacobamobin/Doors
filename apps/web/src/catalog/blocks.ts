/**
 * The typed answer contract for /api/chat, from `@rooms/core` (blocks.ts). Type-only imports: the
 * core barrel also carries server code that must never reach the browser bundle.
 */
import type { Answer, Block, DoorResponse, DoorRowOut, Step } from '@rooms/core';

export type { Block, DoorResponse, Step };
export type ChatAnswer = Answer;
/** Door rows as the server dresses them; locally computed rows have no person attached. */
export type DoorResponseRow = Omit<DoorRowOut, 'person' | 'viaPerson'> & Partial<Pick<DoorRowOut, 'person' | 'viaPerson'>>;

export interface ChatHandlers {
  step(s: Step): void;
  /** model answers: the lead sentence, before the card's layout is composed */
  lead?(l: { text: string }): void;
  answer(a: ChatAnswer): void;
  done(): void;
  error(e: unknown): void;
}
