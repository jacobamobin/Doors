/**
 * One-tap intro links. The token carries what the bridge needs to decide (names, the shared evidence,
 * the blurb), so the page works without a round trip; a "yes" is broadcast to any open Rooms tab so
 * the link turns solid on the map.
 */
import type { Graph, NodeRef } from '@rooms/core';
import { nodeName, sharedEvents, indexGraph } from '@/state/graph';

export interface IntroPayload {
  me: string;
  bridge: { id: string; name: string; photoUrl: string | null };
  about: { id: string; name: string; photoUrl: string | null } | null;
  target: string;
  evidence: { text: string; url: string }[];
  blurb: string;
}

const enc = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));

export function introUrl(g: Graph, bridgeId: string, aboutId: string | null, target: NodeRef, blurb: string): string {
  const b = g.people[bridgeId], a = aboutId ? g.people[aboutId] : null;
  const ix = indexGraph(g);
  const evidence: IntroPayload['evidence'] = [];
  if (a) {
    for (const e of g.edges)
      if (e.kind === 'teammate' && ((e.src.id === bridgeId && e.dst.id === aboutId) || (e.dst.id === bridgeId && e.src.id === aboutId))) evidence.push({ text: e.evidence, url: e.sourceUrl });
    for (const ev of sharedEvents(g, ix, bridgeId, aboutId!).slice(0, 2)) evidence.push({ text: `Both at ${g.events[ev].name}`, url: g.events[ev].url });
  }
  const p: IntroPayload = {
    me: g.people[g.meId].name,
    bridge: { id: bridgeId, name: b.name, photoUrl: b.photoUrl },
    about: a ? { id: a.id, name: a.name, photoUrl: a.photoUrl } : null,
    target: nodeName(g, target),
    evidence: evidence.slice(0, 3),
    blurb,
  };
  return `${window.location.origin}/intro/${enc(JSON.stringify(p))}`;
}

export function readIntro(token: string): IntroPayload | null {
  try {
    return JSON.parse(dec(token)) as IntroPayload;
  } catch {
    return null;
  }
}
