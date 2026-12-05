/** The live world, for UI code that needs to fly the camera, hit-test or find a node on screen. */
import type { NodeRef } from '@rooms/core';

export interface WorldApi {
  flyTo(n: NodeRef): void;
  flyHome(): void;
  /** Fly to show every node, leaving `rightPx` of the screen free for the answer column. */
  frame(nodes: NodeRef[], rightPx?: number): void;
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
