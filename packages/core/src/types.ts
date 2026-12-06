export type NodeKind = 'person' | 'event' | 'place' | 'company' | 'niche';
export type EdgeKind = 'attended' | 'teammate' | 'works_at' | 'hosted' | 'role_at'
  // Public-data ties between two people (graph.ts PERSON_TIE_KINDS); 'follows' is a one-way GitHub follow (ranking only).
  | 'collaborator' | 'mutual_follow' | 'same_org' | 'coworker' | 'classmate' | 'follows'
  // Named and tagged together in a public LinkedIn post (linkedinties.ts).
  | 'post_mention';

export interface NodeRef {
  kind: NodeKind;
  id: string;
}

export interface Person {
  id: string;
  name: string;
  photoUrl: string | null;
  headline: string | null;
  devpost: string | null;
  github: string | null;
  lumaId: string | null;
  x: string | null;
  instagram: string | null;
  email: string | null;
  site: string | null;
  /** Set only when the person's role at a place or event is stated on a public page. */
  publicRole: string | null;
  confidence: number;
  hidden: boolean;
  /** From the person's own public profiles (Devpost, GitHub, LinkedIn). Optional: absent when unknown. */
  company?: string | null;
  jobTitle?: string | null;
  school?: string | null;
  location?: string | null;
  /** "Software Engineer at Shopify" when the title and company are stated, else null. */
  role?: string | null;
  /** Profiles the person lists for themselves (their Devpost, GitHub, LinkedIn, X, Instagram, personal site). */
  links?: { platform: 'devpost' | 'github' | 'linkedin' | 'x' | 'instagram' | 'site'; url: string }[];
}

export interface Event {
  id: string;
  name: string;
  kind: 'hackathon' | 'meetup' | 'other';
  url: string;
  startsAt: string | null;
  endsAt: string | null;
  lat: number | null;
  lng: number | null;
  placeId: string | null;
  /** The listing gave only a date, no time of day. Show "all day", never 12:00 a.m. */
  allDay?: boolean;
  /** Public posts found about this event (event_posts). */
  postCount?: number;
  /** Cover image from the Luma listing, when there is one. */
  coverUrl?: string | null;
  /** Registered or going count when known (the largest count seen), e.g. 88 for HackAI. */
  attendeeCount?: number | null;
}

export interface Place {
  id: string;
  name: string;
  kind: string;
  address: string | null;
  lat: number;
  lng: number;
  photoUrl: string | null;
  externalId: string | null;
}

export interface Edge {
  id: string;
  src: NodeRef;
  dst: NodeRef;
  kind: EdgeKind;
  /** One human-readable line, e.g. `Built "Sourced" together`. */
  evidence: string;
  sourceUrl: string;
  confidence: number;
  confirmed: boolean;
}

export interface Graph {
  meId: string;
  /** StreetPass encounters between the owner and others (see passrule.ts). Real ones always; sample (demo) ones only in StreetPass answers. */
  streetpass?: import('./passrule').GraphPass[];
  people: Record<string, Person>;
  events: Record<string, Event>;
  places: Record<string, Place>;
  edges: Edge[];
}

export interface AgentEvent {
  seq: number;
  at: string;
  agent: string;
  status: 'running' | 'done' | 'failed';
  message: string;
  url: string | null;
  /** GPU agents only (additive): phase start|end|final, callId, slot, role, tool, query, url, domain, ms, ok, tokens {in,out}, fromSlot, runId,
   * finding {claim, quote, source, verified, newPerson}, final, recalled, gpu (null: Model Hub does not say which GPU served a call). */
  data?: Record<string, unknown> | null;
}

/** People below this confidence are never returned by an API. */
export const MIN_CONFIDENCE = 0.6;
