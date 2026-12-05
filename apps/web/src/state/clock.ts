/**
 * One clock for everything that animates or is scheduled: the render loop advances it, and so does
 * `window.__rooms.tick(seconds)` when the tab is hidden. Timers here never use setTimeout, so a
 * deterministic tick replays the whole first-run sequence.
 */
type Job = { at: number; fn: () => void };

let now = 0;
const jobs: Job[] = [];
const listeners = new Set<(dt: number, t: number) => void>();

export const clock = {
  get now() {
    return now;
  },
  advance(dt: number) {
    now += dt;
    for (let i = 0; i < jobs.length; ) {
      if (jobs[i].at <= now) {
        const j = jobs.splice(i, 1)[0];
        try {
          j.fn();
        } catch (e) {
          console.error(e);
        }
      } else i++;
    }
    for (const l of listeners) l(dt, now);
  },
  after(seconds: number, fn: () => void): () => void {
    const job = { at: now + seconds, fn };
    jobs.push(job);
    return () => {
      const i = jobs.indexOf(job);
      if (i >= 0) jobs.splice(i, 1);
    };
  },
  every(seconds: number, fn: () => void): () => void {
    let cancel = () => {};
    const loop = () => {
      fn();
      cancel = clock.after(seconds, loop);
    };
    cancel = clock.after(seconds, loop);
    return () => cancel();
  },
  onTick(fn: (dt: number, t: number) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
