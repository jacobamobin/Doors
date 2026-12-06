'use client';
import { MentionsProvider } from './mentions';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useRooms, type Answer } from '@/state/store';
import { world } from '@/world/instance';
import { cleanMsg } from '@/ui/format';
import type { NodeRef } from '@rooms/core';
import type { Block } from './blocks';
import { EventCard, IntroCard, Lead, ListBlock, Note, PathView, PeopleRow, PlaceCard, ScheduleCard } from './cards';
import { DoorAnswer } from './DoorAnswer';
import { MessagePreview } from './MessagePreview';
import { doorMode } from './local';
import { ConfirmCard } from './ConfirmCard';
import { CityBlock, PostsBlock } from './city';
import { BarsBlock, CalloutBlock, ChipsBlock, CompareBlock, MinimapBlock, StatsBlock, StepsBlock, TimelineBlock } from './gen';
import { PassesBlock } from './StreetPassBlock';
import { DoorsBlock } from './Doors';
import { ANSWER_RIGHT_PX } from '@/ui/layout';

/** Every node an answer mentions, in order, without repeats. */
function refsOf(blocks: Block[]): NodeRef[] {
  const out: NodeRef[] = [];
  const add = (r: NodeRef) => { if (!out.some((o) => o.kind === r.kind && o.id === r.id)) out.push(r); };
  for (const b of blocks) {
    if (b.type === 'people') b.people.forEach((p) => add({ kind: 'person', id: p.personId }));
    else if (b.type === 'intro') add({ kind: 'person', id: b.personId });
    else if (b.type === 'event') add({ kind: 'event', id: b.eventId });
    else if (b.type === 'schedule') b.items.forEach((it) => add({ kind: 'event', id: it.eventId }));
    else if (b.type === 'place') add({ kind: 'place', id: b.placeId });
    else if (b.type === 'flyTo') add(b.ref);
    else if (b.type === 'minimap') b.refs.forEach(add);
    else if (b.type === 'steps') b.steps.forEach((s) => add({ kind: 'person', id: s.personId }));
  }
  return out;
}

/** Each person once per answer: a door's rows win over a people list naming the same people. */
function tidy(blocks: Block[]): Block[] {
  // the answer's words come before its "ask next" chips: a caveat sent after the chips moves above them
  const ci = blocks.findIndex((b) => b.type === 'chips');
  if (ci >= 0 && blocks.slice(ci + 1).some((b) => b.type === 'text' || b.type === 'callout')) {
    const after = blocks.slice(ci + 1);
    const words: Block[] = after.filter((b) => b.type === 'text' || b.type === 'callout');
    blocks = [...blocks.slice(0, ci), ...words, blocks[ci], ...after.filter((b) => !words.includes(b))];
  }
  // a drafted message never opens by itself: next to an intro card it waits behind that card's
  // draft button (which starts from this draft); elsewhere it shows as a button
  const intro = blocks.find((b) => b.type === 'intro');
  if (intro) {
    const draft = blocks.find((b) => b.type === 'draft');
    blocks = blocks.filter((b) => b.type !== 'draft').map((b) => (b === intro && draft ? ({ ...b, draft } as Block) : b));
  }
  // an intro card draws its own route: a separate path block to the same person says it twice
  if (intro && intro.type === 'intro') blocks = blocks.filter((b) => !(b.type === 'path' && b.toId === intro.personId));
  const door = blocks.find((b) => b.type === 'door');
  if (!door || door.type !== 'door') return blocks;
  const inDoor = new Set([...door.door.known, ...door.door.oneHop, ...door.door.outside].map((r) => r.personId));
  return blocks
    .map((b) => (b.type === 'people' ? { ...b, people: b.people.filter((p) => !inDoor.has(p.personId)) } : b))
    .filter((b) => b.type !== 'people' || b.people.length > 0);
}

/** a question that asks for an intro or a message ("How do I get introduced to David Vu?") */
const ASKS_DRAFT = /\b(introduc\w*|intro|draft|write (a )?(message|note|dm)|message to|reach out)\b/i;

/** A drafted message, open at once (the question asked for it); "Hide draft" folds it. */
function DraftBlock({ name, children }: { name: string | null; children: ReactNode }) {
  // the agent wrote it because it was asked for: it shows at once, in its app's preview
  const [open, setOpen] = useState(true);
  return (
    <div className="c-draft">
      <button className="btn sm draft" onClick={() => setOpen(!open)}>{open ? 'Hide draft' : `Draft message${name ? ` to ${name.split(' ')[0]}` : ''}`}</button>
      {open && children}
    </div>
  );
}

/** The catalogue: every block type an answer may use. Unknown types render nothing. */
function BlockView({ block, query, cap, next }: { block: Block; query: string; cap: number; next?: Block }) {
  const g = useRooms((s) => s.graph);
  if (!g) return null;
  switch (block.type) {
    case 'text': return <Lead text={block.text} />;
    case 'people': return <PeopleRow title={block.title || undefined} cap={cap} people={block.people.map((p) => ({ personId: p.personId, reason: p.reason, sourceUrl: p.sourceUrl ?? undefined }))} />;
    case 'intro': {
      const d = (block as { draft?: Extract<Block, { type: 'draft' }> }).draft;
      const dt = d ? d.target ?? { kind: 'person' as const, id: d.aboutId ?? d.toId } : null;
      return <IntroCard personId={block.personId} why={block.why} history={block.history} path={block.path} openDraft={!!d || ASKS_DRAFT.test(query)} draft={d && dt ? { toId: d.toId, aboutId: d.aboutId, target: dt, mode: d.aboutId ? doorMode(g, dt, query) : 'hi', draft: { ...d.draft } } : undefined} />;
    }
    case 'path': return <PathView from={block.fromId && g.people[block.fromId] ? block.fromId : g.meId} to={block.toId} given={block.steps} />;
    case 'event': return <><EventCard eventId={block.eventId} /><Note text={block.note} /></>;
    case 'schedule': return <ScheduleCard title={block.title} items={block.items} />;
    case 'place': return <><PlaceCard placeId={block.placeId} /><Note text={block.note} /></>;
    case 'door': return <DoorAnswer door={block.door} mode={doorMode(g, block.door.target, query)} />;
    case 'draft': {
      const target = block.target ?? { kind: 'person' as const, id: block.aboutId ?? block.toId };
      return <DraftBlock name={g.people[block.toId]?.name ?? block.person?.name ?? null}><MessagePreview toId={block.toId} aboutId={block.aboutId} target={target} mode={target.kind === 'company' || block.ask?.kind === 'job' ? 'hired' : block.aboutId ? doorMode(g, target, query) : 'hi'} initial={{ ...block.draft }} person={block.person} ask={block.ask ?? null} /></DraftBlock>;
    }
    case 'confirm': return <ConfirmCard action={block.action} label={block.label} payload={block.payload} />;
    case 'flyTo': return null;
    case 'posts': return <PostsBlock block={block} />;
    case 'cityEvents': return <CityBlock block={block} />;
    // composable blocks; a stats strip right above a door card is that card's slim header
    case 'stats': return <StatsBlock block={block} slim={next?.type === 'door'} />;
    case 'timeline': return <TimelineBlock block={block} cap={cap} />;
    case 'compare': return <CompareBlock block={block} />;
    case 'chips': return <ChipsBlock block={block} />;
    case 'bars': return <BarsBlock block={block} cap={cap} />;
    case 'callout': return <CalloutBlock block={block} />;
    case 'steps': return <StepsBlock block={block} query={query} />;
    case 'minimap': return <MinimapBlock block={block} />;
    case 'passes': return <PassesBlock block={block} cap={cap} />;
    case 'doors': return <DoorsBlock block={block} />;
    // not in the typed contract yet: the data side may send it first
    default: return (block as { type: string }).type === 'list' ? <ListBlock block={block} /> : null;
  }
}

function Trail({ answer }: { answer: Answer }) {
  const thinking = answer.status === 'thinking';
  if (!answer.steps.length && !thinking) return null;
  return (
    <div className={`trail ${thinking ? '' : 'done'}`}>
      {answer.steps.map((s, i) => {
        const live = thinking && i === answer.steps.length - 1;
        return (
          <div key={i} className={`tstep ${live ? 'live' : ''}`} onClick={() => world()?.pulse(s.nodes)}>
            <span className={`dot ${live ? 'live' : 'ok'}`} />
            <span className="tl" title={cleanMsg(s.label)}>{cleanMsg(s.label)}</span>
          </div>
        );
      })}
      {thinking && !answer.steps.length && (
        <div className="tstep live"><span className="dot live" /><span className="tl shimmer">Thinking</span></div>
      )}
    </div>
  );
}

/** fit levels: 1 folds the trail, 2 drops follow-ups and blurbs and compacts rows, 3 drops the chips, 4-6 cap lists at 3, 2, 1 */
const FIT_MAX = 6;

export function AnswerView({ answer }: { answer: Answer }) {
  const ask = useRooms((s) => s.ask);
  // an intro or draft card already has the primary "draft" button; no chip repeating it
  const hasDraft = !!answer.blocks?.some((b) => b.type === 'intro' || b.type === 'draft');
  // two at most, so they sit whole on their own lines (never a chip cut off at the card's edge)
  const followUps = answer.followUps.filter((f) => !(hasDraft && /^(draft|write|send)\b.*\bmessage\b/i.test(f))).slice(0, 2);
  // blocks that drive the map: a door or a path frames its arcs; otherwise everyone the answer
  // names is lit and framed clear of the answer column
  useEffect(() => {
    const blocks = answer.blocks;
    if (!blocks) return;
    const fly = blocks.find((b) => b.type === 'flyTo');
    const framed = blocks.find((b) => b.type === 'door' || b.type === 'path');
    let mine: { nodes: NodeRef[]; edges: [] } | null = null;
    if (!framed) {
      const refs = refsOf(blocks);
      if (refs.length > 1) {
        mine = { nodes: refs, edges: [] };
        useRooms.getState().setHighlight(mine);
      }
    }
    const t = setTimeout(() => {
      const hl = useRooms.getState().highlight;
      const g = useRooms.getState().graph;
      const elsewhere = framed?.type === 'path' && !!framed.fromId && framed.fromId !== g?.meId && !!g?.people[framed.fromId];
      if (framed && hl) world()?.frame(hl.nodes, ANSWER_RIGHT_PX, elsewhere ? 'chain' : 'me');
      else if (framed?.type === 'door') world()?.frame([framed.door.target], ANSWER_RIGHT_PX);
      else if (mine) world()?.frame(mine.nodes, ANSWER_RIGHT_PX, 'people');
      else if (fly?.type === 'flyTo') world()?.frame([fly.ref], ANSWER_RIGHT_PX);
    }, 80);
    return () => {
      clearTimeout(t);
      if (mine && useRooms.getState().highlight === mine) useRooms.getState().setHighlight(null);
    };
  }, [answer.blocks]);
  // the card fits the screen whatever the agent wrote: when it would scroll inside itself, the
  // finished trail folds away first, then the follow-up chips and blurbs go and the rows go compact,
  // and only then does each people list show fewer rows (the rest behind "more")
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  useEffect(() => { setFit(0); }, [answer.blocks, answer.followUps]);
  useLayoutEffect(() => {
    if (answer.status === 'thinking') return;
    const card = box.current?.closest('.card');
    if (!card || fit >= FIT_MAX) return;
    // measured against the room the card can have, not its height while it is still growing open
    // (which used to fold every list to one row on a short screen)
    const room = () => Math.max(card.clientHeight, card.parentElement?.clientHeight ?? 0);
    // an open draft scrolls inside the card: it never makes the answer above it compact
    const check = () => { if (card.querySelector('.msg')) return; if (card.scrollHeight > room() + 1) setFit((f) => Math.min(FIT_MAX, Math.max(f, fit + 1))); };
    check();
    // the card grows open and its rows animate in: look again as its size settles
    const ro = new ResizeObserver(check);
    ro.observe(card);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [answer.status, fit]);
  const cap = fit >= 6 ? 1 : fit >= 5 ? 2 : fit >= 4 ? 3 : 4;
  return (
    <MentionsProvider mentions={answer.mentions}>
    <div ref={box} className={`${fit >= 1 ? 'fit-trail' : ''} ${fit >= 2 ? 'fit-tight' : ''} ${fit >= 3 ? 'fit-chips' : ''}`}>
      <Trail answer={answer} />
      {answer.blocks && tidy(answer.blocks).map((b, i, all) => (
        <div key={i} className={`blk b-${b.type}`} style={{ animationDelay: `${Math.min(i, 6) * 55}ms` }}>
          <BlockView block={b} query={answer.query} cap={cap} next={all[i + 1]} />
        </div>
      ))}
      {/* a model answer: the lead is in, the card is being composed */}
      {answer.status === 'thinking' && !!answer.blocks?.length && (
        <div className="g-skel" aria-busy="true" aria-label="Composing the answer">
          <span className="skel" style={{ width: '100%', height: 54 }} />
          <span className="skel" style={{ width: '86%', height: 14 }} />
          <span className="skel" style={{ width: '64%', height: 14 }} />
        </div>
      )}
      {answer.status === 'error' && <Lead text="The agent stopped before answering. Try asking again." />}
      {followUps.length > 0 && (
        <div className="fups">
          {followUps.map((f, i) => (
            <button key={f} className="fup" style={{ animationDelay: `${(answer.blocks?.length ?? 0) * 70 + i * 50 + 120}ms` }} title={f} onClick={() => ask(f)}>{f}</button>
          ))}
        </div>
      )}
    </div>
    </MentionsProvider>
  );
}
