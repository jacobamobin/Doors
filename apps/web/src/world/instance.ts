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
  /**
   * Screen px the UI covers on each side (a side panel on desktop, the bottom sheet on a phone). Fly-tos
   * frame their subject in what is left, and the map's own controls stand clear of it. null: the
   * world's own guess (the companion panel on the left).
   */
  setInsets(insets: { left?: number; right?: number; top?: number; bottom?: number } | null): void;
  /** Stop drawing (true) and start again (false), e.g. under the landing story. Never plays the entrance. */
  setPaused(paused: boolean): void;
  /**
   * StreetPass: a tie from you to each person you crossed paths with, in ink with orange end dots
   * (dashed: brief, solid: talked, heavier: hung out), and a matching ring on their face. Shown with the
   * default lineage, yields to answers and person pages, null clears. People not on the map are skipped.
   */
  setPassTies(passes: { personId: string; strength: 'brief' | 'talked' | 'hung out'; eventId?: string }[] | null): void;
  /**
   * The person page: ties from that person to you (direct, else through people you both know) in
   * `toViewer`, ties to the people they built with in `others`; everyone else steps back. null clears.
   */
  highlightPerson(id: string | null, colours?: { toViewer?: 'orange' | 'grey'; others?: 'orange' | 'grey' }): void;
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
