'use client';
import { useEffect } from 'react';
import { useRooms, type Answer, type Part } from '@/state/store';
import { world } from '@/world/instance';
import { EventCard, IntroCard, Lead, PathView, PeopleRow, PersonCard, PlaceCard } from './cards';
import { DoorAnswer } from './DoorAnswer';

/** The catalogue: every component an answer may use, keyed by type. Unknown types render nothing. */
function PartView({ part }: { part: Part }) {
  switch (part.type) {
    case 'Lead': return <Lead {...part.props} />;
    case 'PersonCard': return <PersonCard {...part.props} />;
    case 'PeopleRow': return <PeopleRow {...part.props} />;
    case 'PathView': return <PathView {...part.props} />;
    case 'EventCard': return <EventCard {...part.props} />;
    case 'PlaceCard': return <PlaceCard {...part.props} />;
    case 'DoorAnswer': return <DoorAnswer {...part.props} />;
    case 'IntroCard': return <IntroCard {...part.props} />;
    default: return null;
  }
}

export function AnswerView({ answer }: { answer: Answer }) {
  // a door or a place answer brings the camera to the door
  useEffect(() => {
    const door = answer.parts.find((p) => p.type === 'DoorAnswer');
    if (!door || door.type !== 'DoorAnswer') return;
    // frame the door and everyone the answer draws arcs to, once the arcs exist
    const t = setTimeout(() => {
      const hl = useRooms.getState().highlight;
      world()?.frame(hl ? hl.nodes : [door.props.target], 412);
    }, 60);
    return () => clearTimeout(t);
  }, [answer]);
  return (
    <div>
      {answer.parts.map((p, i) => <PartView key={i} part={p} />)}
    </div>
  );
}
