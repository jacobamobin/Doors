/**
 * Local drafts for the message previews, built from real shared history only (never an invented
 * moment). The data track's draft route can replace this; the preview components take a `Draft`.
 */
import type { Graph, Person } from '@rooms/core';
import { sharedHistory } from '@rooms/core/src/graph';

export type Channel = 'imessage' | 'linkedin' | 'instagram' | 'x' | 'gmail';
export const CHANNELS: { id: Channel; label: string }[] = [
  { id: 'imessage', label: 'iMessage' },
  { id: 'linkedin', label: 'LinkedIn' },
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

/** the person's own LinkedIn profile, from their links (people.linkedin or person_links) */
export const linkedinOf = (p: Person): string | null => p.links?.find((l) => l.platform === 'linkedin')?.url ?? null;

export function pickChannel(p: Person, mode: 'in' | 'hired' | 'hi'): Channel {
  if (mode === 'hired' && linkedinOf(p)) return 'linkedin';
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
  // facts only: a shared project or event, never a feeling
  const opener = h.projects[0]
    ? `We built ${h.projects[0].title} together.`
    : h.lastSeen
      ? `We were both at ${h.lastSeen.name}${h.lastSeen.startsAt ? ` in ${month(h.lastSeen.startsAt)}` : ''}.`
      : '';
  const ask = a.mode === 'hi'
    ? `Want to catch up?`
    : about
    ? `Could you introduce me to ${about.name}${about.name !== a.targetName ? ` for ${a.targetName}` : ''}?`
    : a.mode === 'hired'
    ? `I'm interested in roles at ${a.targetName}. Could you tell me how the team hires?`
    : `Could you tell me about ${a.targetName}, or help me get in?`;
  const shared = h.events.length ? ` We've shared ${h.events.length} event${h.events.length === 1 ? '' : 's'}.` : '';
  const together = h.events.length ? ` We've shared ${h.events.length} event${h.events.length === 1 ? '' : 's'}${h.lastSeen ? `, most recently ${h.lastSeen.name}` : ''}.` : '';
  const blurb = `${me.name} is a builder in Toronto.${together} ${first(me.name)} ${about ? `wants to meet ${first(about.name)}` : `wants to hear about ${a.targetName}`}.`;
  if (a.channel === 'gmail') {
    return {
      channel: 'gmail',
      subject: a.mode === 'hi' ? 'Catching up' : about ? `Intro to ${first(about.name)}?` : a.mode === 'hired' ? `Roles at ${a.targetName}` : `Quick question about ${a.targetName}`,
      body: `Hi ${first(to.name)},\n\n${ask}${opener ? ` ${opener}` : ''}${shared}${about ? '\n\nI put a two-line blurb below you can forward.' : ''}\n\nThanks,\n${first(me.name)}`,
      blurb,
    };
  }
  if (a.channel === 'linkedin') {
    // a short professional note (LinkedIn connection notes hold 300 characters)
    let body = `Hi ${first(to.name)}, I hope you're well. ${ask} ${opener} Thank you!`.replace(/\s+/g, ' ').trim();
    if (body.length > 300) body = `Hi ${first(to.name)}, ${ask} Thank you!`;
    return { channel: 'linkedin', subject: null, body: body.slice(0, 300), blurb };
  }
  let body = `Hey ${first(to.name)}, it's ${first(me.name)}. ${ask} ${opener}`.trim();
  if (body.length > 280) body = `Hey ${first(to.name)}, it's ${first(me.name)}. ${ask}`;
  return { channel: a.channel, subject: null, body: body.slice(0, 280), blurb };
}

export function openUrl(d: Draft, to: Person): string {
  switch (d.channel) {
    case 'gmail':
      return `mailto:${to.email ?? ''}?subject=${encodeURIComponent(d.subject ?? '')}&body=${encodeURIComponent(d.body)}`;
    case 'linkedin':
      return linkedinOf(to) ?? 'https://www.linkedin.com/messaging/';
    case 'x':
      return 'https://x.com/messages';
    case 'instagram':
      return 'https://instagram.com/direct/inbox';
    default:
      return `sms:&body=${encodeURIComponent(d.body)}`;
  }
}
