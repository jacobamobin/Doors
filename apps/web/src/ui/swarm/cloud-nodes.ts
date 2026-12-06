/** The cloud's bubbles from the run's real lanes (fleet) and rows (/swarm). Nothing here is made up. */
import type { Graph } from '@rooms/core';
import type { CloudNode, CloudState } from './Cloud';
import type { Fleet, FleetAgent } from './fleet-data';
import { pageTitle } from './Stage';
import type { SwarmAgent } from './data';

/** the person a lane's goal is about ("Find where Ada Lovelace works" -> "Ada Lovelace"), when it names one */
export function goalPerson(goal: string | null | undefined): string | null {
  const g = (goal ?? '').trim();
  const m = /^Find where (.+?) works/i.exec(g) ?? /^Find what is public about (.+?)'s work/i.exec(g) ?? /^Find who organises.*?sponsors (.+?)(?: \(|\.|$)/i.exec(g) ?? /^(?:Research|Profile|Look up)\s+(.+?)(?:\.|$)/i.exec(g);
  return m ? m[1].trim().split(/\s+/).slice(0, 3).join(' ') : null;
}

const LIVE = new Set(['search', 'fetch', 'read', 'verify', 'think', 'other']);
export function laneState(a: FleetAgent): CloudState {
  if (a.state === 'save') return 'save';
  if (LIVE.has(a.state)) return 'live';
  if (a.state === 'recalled') return 'mem';
  if (a.state === 'done') return 'done';
  if (a.state === 'failed') return 'failed';
  return 'idle';
}

export function photoIndex(graph: Graph | null): Map<string, string> {
  const m = new Map<string, string>();
  if (graph) for (const p of Object.values(graph.people)) if (p.photoUrl && p.id !== graph.meId) m.set(p.name.toLowerCase(), p.photoUrl);
  return m;
}

const siteName = (host: string | null) => {
  if (!host) return null;
  const h = host.replace(/^www\./, '');
  if (/devpost/.test(h)) return 'Devpost';
  if (/github/.test(h)) return 'GitHub';
  if (/linkedin/.test(h)) return 'LinkedIn';
  if (/lu\.?ma/.test(h)) return 'Luma';
  if (/instagram/.test(h)) return 'Instagram';
  return h.split('.').slice(-2, -1)[0]?.replace(/^\w/, (c) => c.toUpperCase()) ?? h;
};

/** a lane as a bubble; `wallNow` maps the fleet's event clock to performance.now() for the finding flash */
export function laneNode(a: FleetAgent, photos: Map<string, string>, fleet: Fleet, wallNow: number): CloudNode {
  const who = goalPerson(a.cur?.goal);
  const host = a.last?.host ?? null;
  const step = a.last;
  const fresh = step?.finding && fleet.lastAt - step.at < 2600 ? step : null;
  return {
    id: `lane:${a.slot}`,
    state: laneState(a),
    group: who ?? siteName(host) ?? '',
    host,
    photo: who ? photos.get(who.toLowerCase()) ?? null : null,
    name: who ?? `Agent ${a.slot}`,
    detail: a.state === 'recalled' ? null : step ? (step.query ? `“${step.query}”` : host) : null,
    flashAt: fresh ? wallNow - (fleet.lastAt - fresh.at) : null,
    claim: fresh?.finding?.claim ?? null,
  };
}

/** a page row as a bubble (recalled pages, pages read without lane detail) */
export function rowNode(a: SwarmAgent): CloudNode {
  const state: CloudState = a.status === 'cached' ? 'mem' : a.status === 'running' || a.status === 'extracting' ? 'live' : a.status === 'failed' ? 'failed' : a.status === 'done' ? 'done' : 'idle';
  return { id: `row:${a.id}`, state, group: a.source === 'Web' ? '' : a.source, host: a.host ?? null, photo: null, name: pageTitle(a) || a.source, detail: a.host ?? null };
}
