import { sharedHistory } from './graph';
import { frontier } from './llm';
import type { Graph, NodeRef, Person } from './types';

export type Channel = 'imessage' | 'instagram' | 'x' | 'gmail';

export function pickChannel(p: Person, mode: 'in' | 'hired'): Channel {
  if (mode === 'hired' && p.email) return 'gmail';
  if (p.x) return 'x';
  if (p.instagram) return 'instagram';
  if (p.email) return 'gmail';
  return 'imessage';
}

export interface Draft { channel: Channel; subject: string | null; body: string; blurb: string }

export interface DraftArgs {
  me: Person; to: Person; about: Person | null; target: NodeRef; targetName: string;
  evidence: string[]; channel: Channel;
  /** Real shared moments between me and the recipient, from sharedHistory. */
  moments?: string[];
}
export type ModelCall = (system: string, user: string) => Promise<string>;

const defaultModel: ModelCall = async (system, user) => {
  const r = (await frontier().chat.completions.create({
    model: process.env.OPENROUTER_MODEL ?? 'anthropic/claude-sonnet-5.5', temperature: 0.4, max_tokens: 1500, reasoning: { effort: 'low' },
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  } as never)) as { choices: { message?: { content?: string | null } }[] };
  return r.choices[0]?.message?.content ?? '';
};

/** Real moments (events, projects) shared between two people, newest first, as short sentences. */
export function momentsBetween(g: Graph, a: string, b: string): string[] {
  const h = sharedHistory(g, a, b);
  return [
    ...h.events.map((e) => `we were both at ${e.name}${e.startsAt ? ` (${e.startsAt.slice(0, 10)})` : ''}`),
    ...h.projects.map((p) => `we built "${p.title}" together`),
  ];
}

export async function draftMessage(a: DraftArgs, model: ModelCall = defaultModel): Promise<Draft> {
  const chat = a.channel !== 'gmail';
  const system = [
    'You write as the sender, in first person, the way a friendly person texts: short, natural, casual, specific. No corporate tone, no "I hope this message finds you well", no exclamation stacking, no emojis unless the sender would. You are asking a mutual contact for an introduction.',
    'Open with ONE concrete shared moment from the list given. Never invent a moment. If the list is empty, open by mentioning the mutual person instead.',
    'State only what the evidence and sharedMoments say. Being at the same event is not building something together; never claim shared work, plans or feelings (for example "still thinking about building X") that are not in sharedMoments.',
    ({ imessage: 'Channel is iMessage: at most 160 characters, lowercase and casual like a text to a friend, no greeting line.', instagram: 'Channel is an Instagram DM: at most 200 characters, friendly and light, one emoji at most.', x: 'Channel is an X DM: at most 200 characters, brisk and direct, no hashtags.', gmail: '' } as Record<string, string>)[a.channel],
    chat ? 'No subject line. Keep it genuinely short.' : 'Include a short subject line and a sign-off with the sender first name; 4-6 short lines.',
    'Never use gendered pronouns (he, she, him, her): use first names or "they". Never say the recipient has agreed or is passing the intro along; this is a request.',
    'Also write "blurb": two sentences the recipient can forward to the person being introduced.',
    'Reply as JSON: {"subject": string|null, "body": string, "blurb": string}. This is a draft; never claim it was sent.',
  ].join(' ');
  const user = JSON.stringify({
    sender: a.me.name, recipient: a.to.name, introduceTo: a.about?.name ?? null, goal: `reach ${a.targetName}`,
    sharedMoments: a.moments ?? [], evidence: a.evidence.slice(0, 5), channel: a.channel,
  });
  let j: { subject?: string | null; body?: string; blurb?: string } = {};
  const rawOut = await model(system, user);
  try {
    const m = rawOut.match(/\{[\s\S]*\}/);
    j = JSON.parse(m ? m[0] : rawOut);
  } catch {
    // Not JSON: if the model wrote a plain message, use it as the body.
    if (rawOut.trim() && !/^\s*[\[{]/.test(rawOut)) j = { body: rawOut.trim() };
  }
  let body = (j.body ?? '').trim();
  if (!body) body = `hey ${a.to.name.split(' ')[0]}, ${a.moments?.[0] ?? 'been a minute'}. would you be up for introducing me to ${a.targetName}?`;
  const cap = a.channel === 'imessage' ? 160 : 200;
  if (chat && body.length > cap) { const cut = body.slice(0, cap); const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! ')); body = stop > cap * 0.5 ? cut.slice(0, stop + 1) : cut.slice(0, cap - 1).trimEnd() + '…'; }
  return {
    channel: a.channel,
    subject: chat ? null : (j.subject?.trim() || `Intro to ${a.targetName}?`),
    body,
    blurb: (j.blurb ?? '').trim() || `${a.me.name} would love to be introduced to ${a.targetName}.`,
  };
}
