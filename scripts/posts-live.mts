// Usage: tsx --env-file=.env scripts/posts-live.mts [--hours=5] [--every=30]
// The afternoon loop. Every 30 minutes: search for HackAI @ StanHQ posts from the last 48 hours (the SOON events once, on the first round),
// judge, enrich, link and store previews for what is new. The time left in each round goes to the long jobs, one at a time, in order:
// Devpost profile links, GitHub profile links, re-linking every mention, LinkedIn profiles (approved budget), people's own posts, then discovery for the
// Toronto hackathons 2024-2026 and 2023. Only one child script runs at any moment, each with a small database share (DB_INFLIGHT=2, DB_POOL=2).
import { spawnSync } from 'node:child_process';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const end = Date.now() + Number(arg('hours', '5')) * 3_600_000, every = Number(arg('every', '30')) * 60_000;
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), '[live]', ...a);
const env = { ...process.env, DB_INFLIGHT: '2', DB_POOL: '2' };

function run(script: string, args: string[]): string {
  const r = spawnSync('apps/worker/node_modules/.bin/tsx', [`scripts/${script}.mts`, ...args], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  process.stdout.write(out.split('\n').filter((l) => l.trim()).slice(-6).map((l) => `  ${script}: ${l}`).join('\n') + '\n');
  return out;
}
const mins = (until: number) => Math.max(1, Math.floor((until - Date.now()) / 60_000) - 1);

// Long jobs, each repeated until its output says nothing is left.
const jobs: { name: string; args: () => string[]; done: (o: string) => boolean; once?: boolean }[] = [
  { name: 'people-posts', args: () => ['--set=priority', '--limit=1500'], done: (o) => / 0 people with a handle to search|cap reached|share of the cap/.test(o) },
  { name: 'profiles-harvest', args: () => ['--source=devpost', '--limit=30000'], done: (o) => / 0 devpost profiles to read/.test(o) },
  { name: 'profiles-harvest', args: () => ['--source=github', '--limit=30000'], done: (o) => / 0 github profiles to read/.test(o) },
  { name: 'posts-enrich', args: () => ['--relink', '--limit=0'], done: () => true },
  { name: 'linkedin-profiles', args: () => ['--limit=400'], done: (o) => / 0 LinkedIn profiles to read|is reached|cap reached/.test(o) },
  { name: 'people-posts', args: () => ['--limit=600'], done: (o) => / 0 people with a handle to search|cap reached|share of the cap/.test(o) },
  { name: 'posts-discover', args: () => ['--series=4'], done: (o) => /this batch: ;/.test(o) || /this batch: \s*$/m.test(o) },
  { name: 'posts-enrich', args: () => ['--limit=300'], done: () => true },
  { name: 'posts-discover', args: () => ['--series=4', '--years=2023'], done: (o) => /this batch: ;/.test(o) || /this batch: \s*$/m.test(o) },
];
let job = 0, round = 0;
while (Date.now() < end) {
  const next = Date.now() + every;
  log(`round ${++round}`);
  run('posts-discover', ['--live', round === 1 ? '--series=3' : '--only=hackai', '--minutes=8']);
  run('posts-enrich', ['--limit=80', '--minutes=6']);
  run('posts-thumbs', ['--limit=100', '--minutes=3']);
  while (job < jobs.length && Date.now() < next - 90_000) {
    const j = jobs[job];
    const o = run(j.name, [...j.args(), `--minutes=${mins(next)}`]);
    if (j.done(o)) { log(`${j.name} ${j.args().join(' ')} finished`); job++; }
  }
  const wait = next - Date.now();
  if (wait > 0 && Date.now() + wait < end) await new Promise((r) => setTimeout(r, wait));
}
log('done');
