/** What the tabletop scene needs from the map: a still copy taken when the viewer steps in. */
import type { Area } from '../area';
import type { LatLng } from '../projection';

export interface XrPerson {
  id: string;
  name: string;
  photo: string | null;
  /** metres from you, as on the map */
  x: number;
  z: number;
  /** 0 outside, 1 one hop, 2 known, 3 you */
  tier: number;
  /** named by what is open (an answer or a person page) */
  inAnswer: boolean;
  /** one line on why they matter (the tie's evidence, else their role) */
  why: string;
  /** the door they are at, when there is one */
  door: string;
}

export interface XrPin {
  id: string;
  name: string;
  /** a short second line (date, distance) */
  sub: string;
  x: number;
  z: number;
  /** the door that is open */
  hot: boolean;
}

export interface XrTie {
  a: string;
  b: string;
  tone: 'accent' | 'soft' | 'grey';
  /** the ties that matter are thicker */
  main: boolean;
}

export interface XrSnapshot {
  area: Area | null;
  /** where you are: the table's centre */
  origin: LatLng;
  /** metres of map round you the table shows */
  radius: number;
  /** the map's bearing (radians): the table turns so its near side is the map's bottom edge */
  heading: number;
  meId: string;
  people: XrPerson[];
  pins: XrPin[];
  ties: XrTie[];
}

export interface XrHooks {
  /** a fresh copy of the map's state */
  snapshot(): XrSnapshot;
  /** the main map stops drawing while the table is up, and starts again after */
  pause(on: boolean): void;
  /** the person picked on the table (null: cleared), so the page can follow */
  select?(id: string | null): void;
}
