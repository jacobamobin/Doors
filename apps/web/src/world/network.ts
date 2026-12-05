/**
 * Network view: everyone you know lifted off the map into a force-directed graph. Groups are the
 * hackathon or company where people built things together; groups attract inward and repel each
 * other, links are "worked together" (teammate and works_at).
 */
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationNodeDatum, type SimulationLinkDatum } from 'd3-force';
import type { Graph } from '@rooms/core';
import { eventTime, type Index } from '@/state/graph';

export interface Group {
  id: string;
  label: string;
  members: string[];
}

/** Each person joins the group of their most recent project (else their workplace); the rest are "Others". */
export function groupsOf(g: Graph, ix: Index): { groups: Group[]; of: Map<string, string>; bridges: Set<string> } {
  const of = new Map<string, string>();
  const labels = new Map<string, string>();
  const touched = new Map<string, Set<string>>(); // person → groups their teammates are in
  const eventOfProject = new Map<string, string>(); // project url → event id
  for (const e of g.edges) {
    if (e.kind !== 'teammate') continue;
    // project urls map to the hackathon both teammates attended most recently
    if (eventOfProject.has(e.sourceUrl)) continue;
    const a = ix.attended.get(e.src.id), b = ix.attended.get(e.dst.id);
    if (!a || !b) continue;
    const shared = [...a].filter((x) => b.has(x) && g.events[x]?.kind === 'hackathon');
    const m = /together at (.+)$/.exec(e.evidence)?.[1];
    const named = shared.find((x) => g.events[x]?.name === m);
    const pick = named ?? shared.sort((x, y) => (eventTime(g, y) || 0) - (eventTime(g, x) || 0))[0];
    if (pick) eventOfProject.set(e.sourceUrl, pick);
  }
  for (const id of Object.keys(g.people)) {
    if (id === g.meId) continue;
    let best: string | null = null, bestT = -Infinity;
    for (const [, e] of ix.mates.get(id) ?? []) {
      const ev = eventOfProject.get(e.sourceUrl);
      if (!ev) continue;
      const t = eventTime(g, ev) || 0;
      (touched.get(id) ?? touched.set(id, new Set()).get(id)!).add('ev:' + ev);
      if (t > bestT) { bestT = t; best = 'ev:' + ev; }
    }
    if (!best) {
      const w = g.edges.find((e) => e.kind === 'works_at' && e.src.id === id);
      if (w) best = 'pl:' + w.dst.id;
    }
    const gid = best ?? 'others';
    of.set(id, gid);
    if (!labels.has(gid)) labels.set(gid, gid === 'others' ? 'No shared room yet' : gid.startsWith('ev:') ? g.events[gid.slice(3)]?.name ?? 'A hackathon' : g.places[gid.slice(3)]?.name ?? 'A company');
  }
  // people with no room of their own join a teammate's group; only the truly unplaced remain
  for (const [id, gid] of of) {
    if (gid !== 'others') continue;
    const mate = g.edges.find((e) => e.kind === 'teammate' && (e.src.id === id || e.dst.id === id) && of.get(e.src.id === id ? e.dst.id : e.src.id) && of.get(e.src.id === id ? e.dst.id : e.src.id) !== 'others');
    if (mate) of.set(id, of.get(mate.src.id === id ? mate.dst.id : mate.src.id)!);
  }
  const groups = new Map<string, Group>();
  for (const [id, gid] of of) (groups.get(gid) ?? groups.set(gid, { id: gid, label: labels.get(gid)!, members: [] }).get(gid)!).members.push(id);
  const bridges = new Set<string>();
  for (const [id, set] of touched) if (set.size > 1) bridges.add(id);
  const list = [...groups.values()].sort((a, b) => (a.id === 'others' ? 1 : 0) - (b.id === 'others' ? 1 : 0) || b.members.length - a.members.length);
  return { groups: list, of, bridges };
}

interface N extends SimulationNodeDatum { id: string; gid: string }

export class NetworkLayout {
  private sim: Simulation<N, SimulationLinkDatum<N>> | null = null;
  private nodes = new Map<string, N>();
  anchors = new Map<string, { x: number; z: number }>();
  groups: Group[] = [];
  bridges = new Set<string>();

  /** Build (or rebuild) the simulation. `scale` is metres per unit of spacing. */
  build(g: Graph, ix: Index, ids: string[], spacing: number, start: (id: string) => { x: number; z: number }) {
    const { groups, of, bridges } = groupsOf(g, ix);
    this.bridges = bridges;
    const keep = new Set(ids);
    this.groups = groups.map((gr) => ({ ...gr, members: gr.members.filter((m) => keep.has(m)) })).filter((gr) => gr.members.length);
    // group anchors on a sunflower spiral, bigger groups nearer the middle
    this.anchors.clear();
    const golden = Math.PI * (3 - Math.sqrt(5));
    let acc = 0;
    this.groups.forEach((gr, i) => {
      const r = (Math.sqrt(acc) + 2) * spacing * 1.05; // the middle stays clear for me; packed to fit one screen
      acc += gr.members.length + 6;
      this.anchors.set(gr.id, { x: Math.cos(i * golden) * r, z: Math.sin(i * golden) * r });
    });
    const nodes: N[] = [];
    const prev = this.nodes;
    this.nodes = new Map();
    for (const id of ids) {
      const old = prev.get(id);
      const s = start(id);
      const n: N = { id, gid: of.get(id) ?? 'others', x: old?.x ?? s.x, y: old?.y ?? s.z };
      nodes.push(n);
      this.nodes.set(id, n);
    }
    const links: SimulationLinkDatum<N>[] = [];
    for (const e of g.edges) {
      if (e.kind !== 'teammate') continue;
      const a = this.nodes.get(e.src.id), b = this.nodes.get(e.dst.id);
      if (a && b) links.push({ source: a, target: b });
    }
    this.sim?.stop();
    const anchor = (n: N) => this.anchors.get(n.gid) ?? { x: 0, z: 0 };
    this.sim = forceSimulation(nodes)
      .force('link', forceLink<N, SimulationLinkDatum<N>>(links).distance((l) => ((l.source as N).gid === (l.target as N).gid ? spacing * 1.2 : spacing * 4)).strength((l) => ((l.source as N).gid === (l.target as N).gid ? 0.5 : 0.04)))
      .force('charge', forceManyBody<N>().strength(-spacing * 1.1).distanceMax(spacing * 8))
      .force('x', forceX<N>((n) => anchor(n).x).strength(0.12))
      .force('y', forceY<N>((n) => anchor(n).z).strength(0.12))
      .force('collide', forceCollide<N>(spacing * 0.58))
      .alpha(1)
      .alphaDecay(0.025)
      .stop();
  }

  tick(n = 1) {
    if (!this.sim || this.sim.alpha() < 0.003) return;
    for (let i = 0; i < n; i++) this.sim.tick();
  }

  reheat() {
    this.sim?.alpha(Math.max(this.sim.alpha(), 0.4));
  }

  pos(id: string): { x: number; z: number } | null {
    const n = this.nodes.get(id);
    return n && n.x != null && n.y != null ? { x: n.x, z: n.y } : null;
  }

  stop() {
    this.sim?.stop();
    this.sim = null;
  }
}
