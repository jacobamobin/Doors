// Chat answers about public posts that need no model: "What is <person> posting?", "Show me posts with <person>",
// "Who is posting the most from <event>?". Returns null when the question is not one of these (or names nobody we can resolve).
import type { Answer, Block, EventPost, Step } from './blocks';
import { findEventsByWords } from './citydb';
import { findPersonLoose } from './connect';
import { findPostingPerson, listEventPosts, listPersonPosts, topPosters } from './socialdb';
import type { Graph } from './types';

const STOP = ['the', 'a', 'an', 'this', 'that', 'event', 'hackathon', 'today', 'right', 'now', 'most', 'lately', 'recently'];
const first = (n: string) => n.split(' ')[0];
const GENERIC = /^(?:people|everyone|everybody|folks|they|hackers|attendees|others|anyone|someone|the organi[sz]ers|organi[sz]ers)$/i;

async function resolvePerson(g: Graph, phrase: string): Promise<{ id: string; name: string } | null> {
  const p = phrase.replace(/^@/, '').trim();
  if (!p || GENERIC.test(p)) return null;
  const inG = findPersonLoose(g, p);
  return inG ? { id: inG.id, name: inG.name } : findPostingPerson(p);
}

async function resolveEvent(g: Graph, phrase: string): Promise<{ id: string; name: string; inGraph: boolean } | null> {
  const words = phrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.includes(w));
  if (!words.length) return null;
  const inG = Object.values(g.events).find((e) => words.every((w) => e.name.toLowerCase().includes(w)));
  if (inG) return { id: inG.id, name: inG.name, inGraph: true };
  const hit = (await findEventsByWords(words, 1).catch(() => []))[0];
  return hit ? { ...hit, inGraph: false } : null;
}

/** One posts block per event (the posts block is per event), most posts first, at most three events. */
function byEvent(posts: (EventPost & { eventId?: string; eventName?: string })[]): Block[] {
  const groups = new Map<string, { name: string; posts: EventPost[] }>();
  // A person's own posts that are not about an event stay on their Posts strip; a posts block is per event.
  for (const p of posts) {
    if (!p.eventId) continue;
    const g = groups.get(p.eventId) ?? { name: p.eventName ?? '', posts: [] };
    g.posts.push(p);
    groups.set(p.eventId, g);
  }
  return [...groups.entries()].sort((a, b) => b[1].posts.length - a[1].posts.length).slice(0, 3)
    .map(([eventId, x]) => ({ type: 'posts' as const, eventId, eventName: x.name, posts: x.posts }));
}

export async function socialAnswer(g: Graph, text: string, step: (s: Step) => void): Promise<Answer | null> {
  // "Who is posting the most from HackAI?"
  const top = /\bwho(?:'s| is| are|'re)?\s+(?:posting|posted|posts|sharing|shares|filming)\b[^?]*?\b(?:from|at|about|for|on)\s+(.+?)\s*[?.!]*$/i.exec(text);
  if (top) {
    const ev = await resolveEvent(g, top[1]);
    if (!ev) return null;
    step({ tool: 'event_posts', label: `Counting public posts about ${ev.name}`, nodes: ev.inGraph ? [{ kind: 'event', id: ev.id }] : [] });
    const [posters, posts] = await Promise.all([topPosters(ev.id, 8), listEventPosts(ev.id, { limit: 12, by: 'people' })]);
    if (!posters.length) return { blocks: [{ type: 'text', text: `I haven't found public posts about ${ev.name} yet.` }], followUps: [`Who is at ${ev.name}?`, "What's on in Toronto this week?"] };
    const line = posters.slice(0, 5).map((p) => `${p.name ?? '@' + p.handle} (${p.posts}${p.organiser ? ', organiser account' : ''})`).join(', ');
    const linked = posters.filter((p) => p.personId && p.personId in g.people && p.personId !== g.meId);
    return {
      blocks: [
        { type: 'text', text: `Most public posts about ${ev.name} come from ${line}.` },
        ...(linked.length ? [{ type: 'people' as const, title: `Posting from ${ev.name}`, people: linked.map((p) => ({ personId: p.personId!, reason: `${p.posts} public post${p.posts === 1 ? '' : 's'} from ${ev.name}`, sourceUrl: null })) }] : []),
        ...(posts.length ? [{ type: 'posts' as const, eventId: ev.id, eventName: ev.name, posts }] : []),
      ],
      followUps: [`What are people posting from ${ev.name}?`, `Who is at ${ev.name}?`, 'Who should I meet next?'],
    };
  }

  // "Show me posts with Maya" / "posts tagging @maya"
  const withQ = /\b(?:posts?|reels?|videos?|photos?|pictures?|pics)\s+(?:with|of|featuring|tagging|mentioning|that tag|that mention)\s+(.+?)\s*[?.!]*$/i.exec(text);
  // "What is Maya posting?" / "What has @maya posted?"
  const byQ = /\bwhat(?:'s| is| has| does| did)\s+(.+?)\s+(?:been\s+)?(?:posting|posted|post|sharing|shared)\s*(?:lately|recently|online)?\s*[?.!]*$/i.exec(text);
  const phrase = withQ?.[1] ?? byQ?.[1];
  if (!phrase) return null;
  const person = await resolvePerson(g, phrase);
  if (!person) return null;
  step({ tool: 'person_posts', label: `Finding public posts ${withQ ? 'with' : 'by'} ${first(person.name)}`, nodes: person.id in g.people ? [{ kind: 'person', id: person.id }] : [] });
  const all = (await listPersonPosts(person.id, { limit: 30 })) ?? [];
  const authored = all.filter((p) => p.mentions[0]?.personId === person.id);
  const shown = withQ ? all : authored.length ? authored : all;
  const fu = [`Who can get me to ${first(person.name)}?`, `How do I know ${first(person.name)}?`, 'Who should I meet next?'];
  if (!shown.length) return { blocks: [{ type: 'text', text: `I haven't found public posts ${withQ ? 'with' : 'by'} ${person.name}. Posts are linked to a person only when their handle is on their own public profiles.` }], followUps: fu };
  const events = new Set(shown.map((p) => p.eventId)).size;
  const lead = withQ
    ? `${person.name} is in ${shown.length} public post${shown.length === 1 ? '' : 's'} from ${events} event${events === 1 ? '' : 's'}.`
    : authored.length
      ? `${person.name} has posted ${authored.length} time${authored.length === 1 ? '' : 's'} about ${events} event${events === 1 ? '' : 's'}${all.length > authored.length ? `, and is tagged or mentioned in ${all.length - authored.length} more` : ''}.`
      : `I haven't found posts by ${person.name}, but they are tagged or mentioned in ${all.length}.`;
  return { blocks: [{ type: 'text', text: lead }, ...byEvent(shown)], followUps: fu };
}
