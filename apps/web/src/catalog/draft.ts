/**
 * Local drafts for the message previews, built from real shared history only (never an invented
 * moment). The data track's draft route can replace this; the preview components take a `Draft`.
 */
import type { Graph, Person } from '@rooms/core';
import { sharedHistory } from '@rooms/core/src/graph';

export type Channel = 'imessage' | 'instagram' | 'x' | 'gmail';
export const CHANNELS: { id: Channel; label: string }[] = [
  { id: 'imessage', label: 'iMessage' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'x', label: 'X' },
  { id: 'gmail', label: 'Gmail' },
];
export interface Draft {
  channel: Channel;
  subject: string | null;
  body: string;
  blurb: string;
}

export function pickChannel(p: Person, mode: 'in' | 'hired' | 'hi'): Channel {
  if (mode === 'hired' && p.email) return 'gmail';
  if (p.x) return 'x';
  if (p.instagram) return 'instagram';
  if (p.email) return 'gmail';
  return 'imessage';
}

const first = (n: string) => n.trim().split(/\s+/)[0];
const month = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' }) : '');

export function draftLocal(a: { g: Graph; to: string; about: string | null; targetName: string; mode: 'in' | 'hired' | 'hi'; channel: Channel }): Draft {
  const { g } = a;
  const me = g.people[g.meId], to = g.people[a.to];
  const about = a.about ? g.people[a.about] : null;
  const h = sharedHistory(g, g.meId, a.to);
  const moment = h.projects[0]
    ? `building ${h.projects[0].title} together${h.lastSeen ? ` at ${h.lastSeen.name}` : ''}`
    : h.lastSeen
      ? `${h.lastSeen.name}${h.lastSeen.placeName ? ` at ${h.lastSeen.placeName}` : ''} in ${month(h.lastSeen.startsAt)}`
      : null;
  const opener = moment ? `Still thinking about ${moment}.` : about ? `We both know ${first(about.name)}.` : `Hope you're well.`;
  const goal = a.mode === 'hired' ? `I'm looking at engineering roles at ${a.targetName}` : `I'd love to get into ${a.targetName}`;
  const ask = a.mode === 'hi'
    ? `Are you around this weekend? Would love to catch up and hear what you're building.`
    : about
    ? `${goal} and saw you know ${first(about.name)}. Would you be up for introducing us?`
    : `${goal}. Would you be open to a quick chat or pointing me to the right person?`;
  const shared = h.events.length ? ` We've shared ${h.events.length} room${h.events.length === 1 ? '' : 's'}${h.totalHours ? `, about ${Math.round(h.totalHours)} hours` : ''}.` : '';
  const together = h.events.length ? ` We've shared ${h.events.length} room${h.events.length === 1 ? '' : 's'}${h.lastSeen ? `, most recently ${h.lastSeen.name}` : ''}.` : '';
  const blurb = `${me.name} is a builder in Toronto.${together} ${first(me.name)} would love ${about ? `an intro to ${first(about.name)} about ${a.targetName}` : `to talk about ${a.targetName}`}. OK if I connect you two?`;
  if (a.channel === 'gmail') {
    return {
      channel: 'gmail',
      subject: a.mode === 'hi' ? 'Catching up' : about ? `Intro to ${first(about.name)}?` : a.mode === 'hired' ? `Roles at ${a.targetName}` : `Quick question about ${a.targetName}`,
      body: `Hi ${first(to.name)},\n\n${opener}${shared}\n\n${ask}\n\nHappy to send a short blurb you can forward.\n\nThanks,\n${first(me.name)}`,
      blurb,
    };
  }
  let body = `Hey ${first(to.name)}! ${opener} ${ask}`;
  if (body.length > 280) body = `Hey ${first(to.name)}! ${opener} ${about ? `Could you intro me to ${first(about.name)}?` : `Got a minute about ${a.targetName}?`}`;
  return { channel: a.channel, subject: null, body: body.slice(0, 280), blurb };
}

export function openUrl(d: Draft, to: Person): string {
  switch (d.channel) {
    case 'gmail':
      return `mailto:${to.email ?? ''}?subject=${encodeURIComponent(d.subject ?? '')}&body=${encodeURIComponent(d.body)}`;
    case 'x':
      return 'https://x.com/messages';
    case 'instagram':
      return 'https://instagram.com/direct/inbox';
    default:
      return `sms:&body=${encodeURIComponent(d.body)}`;
  }
}
