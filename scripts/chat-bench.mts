// Usage: OPENROUTER_CHAT_MODEL=... [OPENROUTER_CHAT_SORT=throughput] tsx scripts/chat-bench.mts <sessionId>   Runs ten questions through the real chat code and prints time, tools used, and the answer text.
import { runChat, sql } from '../packages/core/src/index';
const sid = process.argv[2];
const qs = [
  'Who do I know at UofTHacks 13?', 'How could I get into Stan?', 'Who should I meet next?', 'Who can introduce me to a judge at Hack the Valley X?',
  'What have I built at hackathons?', 'Who is the best person for me to team up with?',
  'Which of the people I know have been to more than one hackathon with me, and what did they build?', 'Compare UofTHacks 13 and Hack the Valley X for me: who from my network is at each?',
  'Who is closest to a Stan founder, and what is the shortest route to them?', 'Find someone who knows machine learning and tell me why they fit.',
];
const only = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null;
for (const [i, q] of qs.entries()) {
  if (only && !only.includes(i)) continue;
  const t0 = Date.now(); const tools: string[] = []; let ans = '';
  await runChat({ sessionId: sid, text: q, chips: [] }, (ev, d) => { if (ev === 'step') tools.push((d as { tool: string }).tool); if (ev === 'answer') ans = JSON.stringify(d); }).catch((e) => { ans = 'ERROR ' + String(e).slice(0, 100); });
  console.log(`Q${i} ${((Date.now() - t0) / 1000).toFixed(1)}s [${tools.join(',')}] ${ans.slice(0, 230)}`);
}
await sql().end();
