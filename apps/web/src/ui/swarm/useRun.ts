'use client';
/**
 * The run's numbers and sites for any screen, from counts.ts (the one place they are worked out), plus core's
 * all-time count of model calls. Every component that shows a count calls useRun, so the numbers agree.
 */
import { useEffect, useMemo, useState } from 'react';
import { useRooms } from '@/state/store';
import { ownProfiles, profilesFromServer } from '../profiles';
import type { Swarm } from './data';
import { readSites, runCounts, type ReadSite, type RunCounts } from './counts';
import { useFleet } from './Fleet';
import type { Fleet } from './fleet-data';

export function useRun(swarm: Swarm | null): { counts: RunCounts; sites: ReadSite[]; fleet: Fleet | null } {
  const graph = useRooms((s) => s.graph);
  const picked = useRooms((s) => s.picked);
  const server = useRooms((s) => s.totals);
  const fleet = useFleet(swarm);
  const me = graph ? graph.people[graph.meId] : null;
  const agents = swarm?.agents;
  const profiles = swarm?.profiles;
  const profilesRead = swarm?.totals.profilesRead ?? null;
  const sites = useMemo(() => {
    const rows = agents ?? [];
    // core's own profile statuses when it sends them; else what the rows say
    const own = profiles?.length ? profilesFromServer(profiles) : ownProfiles(rows, { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram });
    return readSites(rows, own, !!profiles?.length, profilesRead);
  }, [agents, profiles, profilesRead, picked, me]);
  const people = graph ? Object.keys(graph.people).length - 1 : null;
  const events = graph ? Object.keys(graph.events).length : null;
  const counts = useMemo(
    () => runCounts({ swarm, sites, lanes: fleet ? { width: fleet.width, active: fleet.totals.active } : null, graph: people != null && events != null ? { people, events } : null, server }),
    [swarm, sites, fleet, people, events, server],
  );
  return { counts, sites, fleet };
}

let lifetime: Promise<number | null> | null = null;
/**
 * Model calls made by Doors agents, all time: core's own count (GET /api/stats/world modelCalls, the same number
 * the onboarding shows). Read once per page; null until it arrives and when it is not sent (then nothing is shown).
 */
export function useLifetimeCalls(): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    let stop = false;
    lifetime ??= fetch('/api/stats/world').then((r) => (r.ok ? r.json() : null)).then((j) => (j && typeof j.modelCalls === 'number' && Number.isFinite(j.modelCalls) && j.modelCalls > 0 ? (j.modelCalls as number) : null)).catch(() => null);
    void lifetime.then((v) => { if (!stop) setN(v); });
    return () => { stop = true; };
  }, []);
  return n;
}
