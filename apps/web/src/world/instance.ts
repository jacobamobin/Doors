/** The live world, for UI code that needs to fly the camera, hit-test or find a node on screen. */
import type { NodeRef } from '@rooms/core';

export interface WorldApi {
  /** Make this the live world: it draws, and UI calls reach it. */
  activate(): void;
  flyTo(n: NodeRef): void;
  flyHome(): void;
  /** People just found (a live run's arrivals): their dots fly in from the panel and land with a ripple. */
  addPeople(ids: string[]): void;
  /** An opaque full-screen UI covers the map (true) or has gone (false): the map all but stops drawing while covered. */
  setCovered(covered: boolean): void;
  /** The map straight down ('2d') or pitched ('3d'); animated, kept for the session. The map draws its own 2D/3D pill too. */
  setViewMode(mode: '2d' | '3d'): void;
  readonly viewMode: '2d' | '3d';
  /** Frame a city event's venue (with you), leaving `rightPx` free for a card. */
  /** `ev`: the listing, for a venue the city layer has no bead for (one of your own events is a room) */
  flyToCity(id: string, rightPx?: number, ev?: { lat: number | null; lng: number | null; url?: string } | null): void;
  /** A brief spring pop on each node, with a spark from me to it: "the agent is looking here". */
  pulse(nodes: NodeRef[]): void;
  /** Fly to show every node, leaving `rightPx` of the screen free for the answer column. */
  /** 'me' frames you and the arcs to them; 'chain' a route between two others; 'people' just the named people */
  frame(nodes: NodeRef[], rightPx?: number, mode?: 'me' | 'chain' | 'people'): void;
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
