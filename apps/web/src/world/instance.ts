/** The live world, for UI code that needs to fly the camera, hit-test or find a node on screen. */
import type { NodeRef } from '@rooms/core';

export interface WorldApi {
  /** Make this the live world: it draws, and UI calls reach it. */
  activate(): void;
  flyTo(n: NodeRef): void;
  flyHome(): void;
  /** A brief spring pop on each node, with a spark from me to it: "the agent is looking here". */
  pulse(nodes: NodeRef[]): void;
  /** Fly to show every node, leaving `rightPx` of the screen free for the answer column. */
  /** fromMe false: a route between two others, framed without you */
  frame(nodes: NodeRef[], rightPx?: number, fromMe?: boolean): void;
  pick(x: number, y: number): NodeRef | null;
  screenOf(n: NodeRef): { x: number; y: number } | null;
  viewBounds(): { south: number; west: number; north: number; east: number };
  onIdle(cb: () => void): () => void;
  setDragging(n: NodeRef | null): void;
  dispose(): void;
}

let current: WorldApi | null = null;
export const setWorld = (w: WorldApi | null) => {
  current = w;
};
export const world = () => current;
export const clearWorld = (w: WorldApi) => {
  if (current === w) current = null;
};
