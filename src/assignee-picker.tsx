import { useRef, useState } from 'react';
import type { Roster, RosterMember } from './model';

interface Props {
  roster: Roster;
  issueId: string;
  teamId: string;
  currentId?: string;
  disabled: boolean;
  onAssign: (id: string | null) => void;
}

export function AssigneePicker({ roster, issueId, teamId, currentId, disabled, onAssign }: Props) {
  const [showOthers, setShowOthers] = useState(false);
  const popover = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pickerId = issueId + '-assignee-picker';
  const team = roster.teams.find(item => item.id === teamId);
  const teammates = roster.members.filter(member => team?.memberIds.includes(member.id));
  const others = roster.members.filter(member => !team?.memberIds.includes(member.id));

  function select(id: string | null) {
    popover.current?.hidePopover();
    trigger.current?.focus();
    if (id !== (currentId ?? null)) onAssign(id);
  }

  function memberOption(member: RosterMember) {
    return <button type="button" key={member.id} aria-pressed={currentId === member.id}
      onClick={() => select(member.id)}>
      <span aria-hidden="true">{member.emoji}</span> {member.shortName}
    </button>;
  }

  return <div>
    <button ref={trigger} type="button" className="assign-trigger" popoverTarget={pickerId}
      disabled={disabled} aria-label={(currentId ? 'Reassign ' : 'Assign ') + issueId}>
      {currentId ? 'Reassign' : 'Unassigned'}
    </button>
    <div ref={popover} id={pickerId} className="assignee-picker" popover="auto"
      role="group" aria-label={'Assignee for ' + issueId}
      onToggle={event => { if (event.newState === 'closed') setShowOthers(false); }}>
      {teammates.length > 0 && <>
        <p>{team?.name}</p>
        <div className="assignee-options">{teammates.map(memberOption)}</div>
      </>}
      <button type="button" aria-pressed={!currentId} onClick={() => select(null)}>Unassigned</button>
      {others.length > 0 && <>
        <button type="button" aria-expanded={showOthers} aria-controls={pickerId + '-others'}
          onClick={() => setShowOthers(value => !value)}>Others</button>
        <div id={pickerId + '-others'} className="assignee-options" hidden={!showOthers}>
          {others.map(memberOption)}
        </div>
      </>}
    </div>
  </div>;
}
