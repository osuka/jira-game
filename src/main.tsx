import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CSSProperties, DragEvent, MouseEvent } from 'react';
import { formatStoryPoints, storyPointOptions } from './model';
import type { Assignment, Backlog, Epic, Release, Story, Subtask } from './model';
import { Icon } from './status-icons';
import { workflow } from './workflow';
import { assignTask, estimateTask, fetchActivity, fetchBacklog, fetchFilter, rankTask, saveFilter, transitionStory } from './jira-client';
import type { Status } from './workflow';
import type { JiraReadEntry, JiraReadTrace } from './jira-client';
import { allReleases } from './jira-filter';
import type { FilterSelection } from './jira-filter';
import { JiraIssuePage, JiraLink } from './jira-issue';
import { Roadmap } from './roadmap';
import { ThemeSelect } from './theme';
import { AssigneePicker } from './assignee-picker';
import board from '../config/board.json';
import roster from '../config/roster.json';
import type { AuditRecord } from 'jira.js/cloud/models';
import './style.css';

type Placement = 'before' | 'after';
type DropTarget = { id: string; placement: Placement; lane?: never } | { lane: Status; id?: never; placement?: never };
type Snapshot = {
  data: Backlog;
  selection: FilterSelection;
  activity: AuditRecord[];
  activityError?: string;
  fetchedAt: number;
};

const cacheKey = 'exchange-standup.snapshot.v3';
document.title = board.title;
const refreshInterval = 60_000;
const open = (status: Status) => status !== 'done' && status !== 'wont-do';
const storiesOf = (release: Release) => release.epics.flatMap(epic => epic.stories);

function releaseParticipants(release: Release, members: Map<string, (typeof roster.members)[number]>) {
  const participants = new Map<string, { name: string; emoji?: string }>();
  for (const epic of release.epics) {
    for (const item of [epic, ...epic.stories.flatMap(story => [story, ...(story.subtasks ?? [])])]) {
      const id = item.assigneeId ?? item.owner;
      const member = members.get(id ?? '');
      const name = member?.shortName ?? item.owner ?? id;
      if (id && name) participants.set(id, { name, emoji: member?.emoji });
    }
  }
  return [...participants].sort(([, a], [, b]) => a.name.localeCompare(b.name));
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function read<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : JSON.parse(stored) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function DescriptionPreview({ id, text, expanded: controlledExpanded, onToggle }: {
  id: string; text: string; expanded?: boolean; onToggle?: () => void;
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const [overflows, setOverflows] = useState(false);
  const preview = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const paragraph = preview.current;
    if (!paragraph) return;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(paragraph).lineHeight);
      setOverflows(paragraph.scrollHeight > lineHeight * 3 + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [expanded, text]);

  return <div className="story-description">
    <p ref={preview} id={id} className={expanded ? undefined : 'description-preview'}>{text}</p>
    {overflows && <button type="button" aria-expanded={expanded} aria-controls={id}
      aria-label={expanded ? 'Collapse description' : 'Expand description'}
      title={expanded ? 'Collapse description' : 'Expand description'}
      onClick={onToggle ?? (() => setLocalExpanded(value => !value))}><Icon name="down" /></button>}
  </div>;
}

function JiraReadLog({ title, entries }: { title: string; entries: JiraReadEntry[] }) {
  return <details className="jira-activity jira-read-log">
    <summary>{title} ({entries.length})</summary>
    <ol>{entries.map(entry => <li key={entry.order}>
      <strong>{entry.label}</strong>
      <small><code>{entry.method} {entry.path}</code>
        {' · '}{entry.status ?? (entry.error ? 'Request failed' : 'Pending')}
        {entry.duration !== undefined && ' · ' + Math.round(entry.duration) + ' ms'}
      </small>
      {entry.error && <small className="alert">{entry.error}</small>}
      {entry.filterJql && <small>Saved JQL <code>{entry.filterJql}</code></small>}
      {entry.issueKeys && <small>
        {entry.issueKeys.length} {entry.issueKeys.length === 1 ? 'issue' : 'issues'}
        {entry.issueKeys.length > 0 && <> · <code>{entry.issueKeys.join(', ')}</code></>}
      </small>}
      {entry.body && <details className="jira-request-body">
        <summary>Request body</summary>
        <pre>{JSON.stringify(entry.body, null, 2)}</pre>
      </details>}
    </li>)}</ol>
  </details>;
}

function App() {
  const [snapshot, setSnapshot] = useState(() => read<Snapshot | null>(cacheKey, null));
  const [descriptionExpansion, setDescriptionExpansion] = useState<Record<string, boolean>>({});
  const [subtaskExpansion, setSubtaskExpansion] = useState<Record<string, boolean>>({});
  const updating = useRef(new Set<string>());
  const [pendingUpdates, setPendingUpdates] = useState<string[]>([]);
  const ranking = useRef(new Map<string, string>());
  const [pendingRanks, setPendingRanks] = useState<string[]>([]);
  const drag = useRef<{ epic?: string; story: string; status: Status; height: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [active, setActive] = useState<{ id: string; completed: boolean } | null>(null);
  const [view, setView] = useState<'epics' | 'workflow'>('epics');
  const savingFilter = useRef(false);
  const [filterPending, setFilterPending] = useState(false);
  const [releaseFilter, setReleaseFilter] = useState<'open' | 'blocked' | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [storageWarning, setStorageWarning] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);
  const refreshSequence = useRef(0);
  const [initialReadLog, setInitialReadLog] = useState<JiraReadEntry[]>([]);
  const [latestReadLog, setLatestReadLog] = useState<JiraReadEntry[]>([]);
  const [operationError, setOperationError] = useState('');

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    setRefreshing(true);
    if (sequence > 1) setLatestReadLog([]);
    const trace: JiraReadTrace = {
      nextOrder: 0,
      report(entry) {
        if (sequence !== 1 && sequence !== refreshSequence.current) return;
        const setLog = sequence === 1 ? setInitialReadLog : setLatestReadLog;
        setLog(previous => {
          const next = [...previous];
          next[entry.order - 1] = entry;
          return next;
        });
      },
    };
    try {
      const audit = fetchActivity(trace).then(activity => ({ activity })).catch((failure: unknown) =>
        ({ activity: [], activityError: errorMessage(failure) }));
      const selection = await fetchFilter(board.filterId, trace);
      const data = await fetchBacklog(board.filterId, trace);
      const next = { data, selection, ...await audit, fetchedAt: Date.now() };
      if (sequence !== refreshSequence.current) return next;
      setSnapshot(next);
      setError('');
      if (!write(cacheKey, next)) setStorageWarning('Browser storage is unavailable.');
      return next;
    } catch (error) {
      if (sequence === refreshSequence.current) setError('Refresh failed. ' + errorMessage(error));
    } finally {
      if (sequence === refreshSequence.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, refreshInterval);
    return () => clearInterval(timer);
  }, [refresh]);

  const activity = snapshot?.activity ?? [];
  const selection = snapshot?.selection ?? allReleases;
  const { teamIds, memberIds } = selection;
  const teamsById = new Map(roster.teams.map(team => [team.id, team]));
  const membersById = new Map(roster.members.map(member => [member.id, member]));
  const assigneeFilterId = (task: Assignment) => task.assigneeId ?? task.owner;
  const teamName = (id: string) => teamsById.get(id)?.name ?? id;
  const teamColor = (id: string) => teamsById.get(id)?.color;

  async function changeFilter(next: FilterSelection) {
    if (!snapshot || savingFilter.current) return;
    savingFilter.current = true;
    setFilterPending(true);
    setOperationError('');
    try {
      await saveFilter(board.filterId, next);
      return await refresh();
    } catch (error) {
      setOperationError('Could not update the release filter: ' + errorMessage(error));
    } finally {
      savingFilter.current = false;
      setFilterPending(false);
    }
  }

  const sourceReleases = snapshot?.data.releases ?? [];
  const matchesMember = (task: Assignment) =>
    !memberIds.length || memberIds.includes(assigneeFilterId(task) ?? '');
  const matchesStoryMember = (story: Story) =>
    matchesMember(story) || Boolean(story.subtasks?.some(matchesMember));
  const matchesTeam = (story: Story) => !teamIds.length || teamIds.includes(story.team);
  const visible = (story: Story) => matchesTeam(story) && matchesStoryMember(story);
  const indexed = new Map(sourceReleases.flatMap(item =>
    storiesOf(item).map(story => [story.id, { story, release: item }])));
  const statusOf = (story: Story) => story.status;
  const blocked = (story: Story) => statusOf(story) === 'blocked';
  const pending = (item: Release) => item.status === 'done' ? [] : storiesOf(item).filter(story => visible(story) && open(statusOf(story)));
  const matchesReleaseFilter = (story: Story) =>
    releaseFilter === 'blocked' ? blocked(story) : open(statusOf(story));
  const rosterReleases = sourceReleases;
  const releases = releaseFilter
    ? rosterReleases.filter(item => pending(item).some(matchesReleaseFilter))
    : rosterReleases;
  const release = releases.find(item => item.id === active?.id && (item.status !== 'done' || active.completed)) ??
    releases.find(item => item.status !== 'done');

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (event.altKey || event.ctrlKey || event.metaKey ||
          target?.closest('input, select, textarea, [contenteditable], [popover]')) return;
      if (event.key.toLowerCase() === 'r') refresh();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [refresh]);

  useEffect(() => {
    if (highlight) document.getElementById(highlight)?.focus();
  }, [highlight, view, release?.id]);

  async function updateTask(issue: string, request: () => Promise<void>) {
    if (updating.current.has(issue)) return;
    updating.current.add(issue);
    setPendingUpdates([...updating.current]);
    setOperationError('');
    try {
      await request();
      await refresh();
    } catch (error) {
      setOperationError('Could not update ' + issue + ': ' + errorMessage(error));
    } finally {
      updating.current.delete(issue);
      setPendingUpdates([...updating.current]);
    }
  }

  async function rankStory(epic: Epic, storyId: string, anchor: string | undefined, placement: Placement) {
    if (ranking.current.has(epic.id) || !anchor || storyId === anchor) return;
    const previous = epic.stories.map(item => item.id);
    if (!previous.includes(storyId) || !previous.includes(anchor)) return;
    const ids = previous.filter(id => id !== storyId);
    ids.splice(ids.indexOf(anchor) + (placement === 'after' ? 1 : 0), 0, storyId);
    if (ids.indexOf(storyId) === previous.indexOf(storyId)) return;

    ranking.current.set(epic.id, storyId);
    setPendingRanks([...ranking.current.values()]);
    setOperationError('');
    try {
      await rankTask(storyId, anchor, placement);
      await refresh();
    } catch (error) {
      setOperationError('Could not rank ' + storyId + ': ' + errorMessage(error));
    } finally {
      ranking.current.delete(epic.id);
      setPendingRanks([...ranking.current.values()]);
    }
  }

  function clearDrag() {
    drag.current = null;
    setDropTarget(null);
  }

  function dragStart(event: DragEvent, epic: Epic | undefined, story: Story) {
    if ((epic && ranking.current.has(epic.id)) || updating.current.has(story.id)) {
      event.preventDefault();
      return;
    }
    const card = event.currentTarget.closest('.story');
    if (!card) return;
    const bounds = card.getBoundingClientRect();
    drag.current = { epic: epic?.id, story: story.id, status: story.status, height: bounds.height };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', story.id);
    event.dataTransfer.setDragImage(card, event.clientX - bounds.left, event.clientY - bounds.top);
  }

  function handleDrop(event: DragEvent, epic: Epic, story: Story, previewPlacement?: Placement) {
    const source = drag.current;
    if (source?.epic !== epic.id || ranking.current.has(epic.id)) return;
    if (source.story === story.id) {
      setDropTarget(null);
      return;
    }
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const placement = previewPlacement ?? (event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after');
    if (event.type === 'drop') {
      clearDrag();
      rankStory(epic, source.story, story.id, placement);
    } else {
      event.dataTransfer.dropEffect = 'move';
      setDropTarget(previous => previous?.id === story.id && previous.placement === placement
        ? previous : { id: story.id, placement });
    }
  }

  function handleWorkflowDrop(event: DragEvent, status: Status) {
    const source = drag.current;
    if (!source || source.epic || updating.current.has(source.story)) return;
    if (source.status === status) {
      setDropTarget(null);
      return;
    }
    event.preventDefault();
    if (event.type === 'drop') {
      clearDrag();
      const item = indexed.get(source.story);
      if (item) changeStatus(item.story, status);
    } else {
      event.dataTransfer.dropEffect = 'move';
      setDropTarget(previous => previous?.lane === status ? previous : { lane: status });
    }
  }

  function leaveDropLane(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
      setDropTarget(null);
    }
  }

  function renderDropPreview(label: string, onDrop?: (event: DragEvent) => void) {
    const source = drag.current;
    if (!source) return null;
    return <div className="story-drop-preview" style={{ minHeight: source.height }}
      onDragOver={onDrop} onDrop={onDrop} aria-hidden="true">
      <strong>{indexed.get(source.story)?.story.title}</strong>
      <span>{label}</span>
    </div>;
  }

  async function followDependency(id: string) {
    const item = indexed.get(id);
    const next = item ? {
      memberIds: matchesStoryMember(item.story) ? memberIds : [],
      teamIds: matchesTeam(item.story) ? teamIds : [],
    } : allReleases;
    const mustRefetch = next.memberIds !== memberIds || next.teamIds !== teamIds;
    const data = mustRefetch ? await changeFilter(next) : snapshot;
    if (!data) return;
    const target = item?.release ?? data.data.releases.find(release => storiesOf(release).some(story => story.id === id));
    if (!target) {
      setOperationError(id + ' is outside the releases available on the board.');
      return;
    }
    setActive({ id: target.id, completed: target.status === 'done' });
    if (releaseFilter && !releases.some(release => release.id === target.id)) setReleaseFilter(null);
    setView('epics');
    if (highlight === id && release?.id === target.id && view === 'epics') {
      document.getElementById(id)?.focus();
    }
    setHighlight(id);
  }

  function filterButton(kind: 'team' | 'member', id: string, className?: string) {
    const selected = kind === 'team' ? teamIds : memberIds;
    const key = kind === 'team' ? 'teamIds' : 'memberIds';
    return {
      type: 'button' as const,
      className: className ? 'filter-button ' + className : 'filter-button',
      'aria-pressed': selected.includes(id),
      disabled: filterPending,
      onClick(event: MouseEvent<HTMLButtonElement>) {
        const additive = event.altKey || event.ctrlKey || event.metaKey;
        const next = selected.includes(id) ? selected.filter(value => value !== id)
          : additive ? [...selected, id] : [id];
        void changeFilter({ ...selection, [key]: next });
      },
    };
  }

  function renderAssignee(task: Subtask, team: string, syncing: boolean) {
    const member = membersById.get(assigneeFilterId(task) ?? '');
    const id = assigneeFilterId(task);
    return <div className="assignee-actions">
      {id && <button {...filterButton('member', id, 'task-assignee')}>
        {member?.emoji && <span aria-hidden="true">{member.emoji} </span>}
        {member?.shortName ?? task.owner ?? id}
      </button>}
      <AssigneePicker roster={roster} issueId={task.id} teamId={team} currentId={id} disabled={syncing}
        onAssign={assigneeId => void updateTask(task.id, () => assignTask(task.id, assigneeId))} />
    </div>;
  }

  function renderDescription(item: { id: string; description?: string }, suffix = '-description') {
    if (!item.description?.trim()) return null;
    const id = item.id + suffix;
    return <DescriptionPreview id={id} text={item.description} expanded={Boolean(descriptionExpansion[id])}
      onToggle={() => setDescriptionExpansion(previous => ({ ...previous, [id]: !previous[id] }))} />;
  }

  const visibleSubtasks = (story: Story) =>
    (story.subtasks ?? []).filter(task => matchesMember(story) || matchesMember(task));

  function subtasksAreExpanded(story: Story) {
    const tasks = story.subtasks ?? [];
    return subtaskExpansion[story.id] ??
      (tasks.some(task => task.status !== 'todo') && tasks.some(task => open(task.status)));
  }

  function renderEstimate(task: Subtask, syncing: boolean) {
    if (task.storyPoints != null) {
      const points = formatStoryPoints(task.storyPoints);
      return <span className="story-points" title={points === '∞' ? 'Cannot be done as-is' : 'Story points'}>
        {points} {points === 1 ? 'pt' : 'pts'}
      </span>;
    }
    const pickerId = task.id + '-estimate';
    return <>
      <button type="button" className="estimate-trigger" popoverTarget={pickerId}
        aria-label={'Set story points for ' + task.id} disabled={syncing}>
        <b>?</b> pts
      </button>
      <div id={pickerId} className="estimate-picker" popover="auto" role="group" aria-label={'Story points for ' + task.id}>
        {storyPointOptions.map(option => {
          const label = formatStoryPoints(option);
          return <button key={option} type="button" popoverTarget={pickerId} popoverTargetAction="hide"
            aria-label={label === '∞' ? 'Infinite, cannot be done as-is' : undefined}
            title={label === '∞' ? 'Cannot be done as-is' : undefined}
            onClick={() => void updateTask(task.id, () => estimateTask(task.id, option))}>
            {label}
          </button>;
        })}
      </div>
    </>;
  }

  function renderSubtask(task: Subtask, team: string) {
    const syncing = pendingUpdates.includes(task.id);
    return <li className="subtask" key={task.id} id={task.id}>
      <div className="subtask-title"><JiraLink issue={task.id} /> {task.title}</div>
      {renderDescription(task)}
      <div className="subtask-details">
        <label className="subtask-status">
          <span>Subtask status</span>
          <select aria-label={'Subtask status for ' + task.id} value={task.status} disabled={syncing}
            onChange={event => selectStatus(task, event.currentTarget.value)}>
            {workflow.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {renderAssignee(task, team, syncing)}
        {renderEstimate(task, syncing)}
        {syncing && <span role="status">Saving…</span>}
      </div>
    </li>;
  }

  function selectStatus(task: Subtask, value: string) {
    const next = workflow.find(([key]) => key === value);
    if (next) changeStatus(task, next[0]);
  }

  function changeStatus(task: Subtask, to: Status) {
    if (to === task.status) return;
    void updateTask(task.id, () => transitionStory(task.id, to));
  }

  function renderStory(story: Story, epic?: Epic) {
    const status = statusOf(story);
    const statusDetails = workflow.find(([key]) => key === status);
    const allSubtasks = story.subtasks ?? [];
    const subtasks = visibleSubtasks(story);
    const subtasksExpanded = subtasksAreExpanded(story);
    const sharedStatus = allSubtasks[0]?.status;
    const collapsedStatus = !subtasksExpanded && allSubtasks.every(task => task.status === sharedStatus)
      ? workflow.find(([key]) => key === sharedStatus)
      : undefined;
    const subtaskListId = story.id + '-subtasks';
    const syncing = pendingUpdates.includes(story.id);
    const rankBusy = epic && epic.stories.some(item => pendingRanks.includes(item.id));
    const isDragSource = Boolean(dropTarget && drag.current?.story === story.id);
    return <article className="story" id={story.id} tabIndex={-1} key={story.id} data-status={status}
      data-drag-source={isDragSource || undefined}
      onDragOver={epic ? event => handleDrop(event, epic, story) : undefined}
      onDrop={epic ? event => handleDrop(event, epic, story) : undefined}>
      <span className="drag-handle" draggable={!rankBusy && !syncing}
        title={epic ? 'Drag to reorder' : 'Drag to another status'}
        onDragStart={event => dragStart(event, epic, story)} onDragEnd={clearDrag}
        aria-hidden="true"><Icon name="grip" /></span>
      <div className="story-meta">
        <JiraLink issue={story.id} />
        <button {...filterButton('team', story.team, 'team')} style={{ '--team': teamColor(story.team) } as CSSProperties}>{teamName(story.team)}</button>
      </div>
      <strong>{story.title}</strong>
      {renderDescription(story)}
      {story.dependencies.length > 0 && <div className="dependencies">
        <span>Depends on</span>
        {story.dependencies.map(id => {
          const item = indexed.get(id);
          return <span className="dependency" key={id}>
            <JiraLink issue={id} />
            {(item || teamIds.length > 0 || memberIds.length > 0) &&
              <button type="button" disabled={filterPending} onClick={() => void followDependency(id)}
                aria-label={'Show ' + id + ' on the board'}>
                {item ? teamName(item.story.team) + ' · ' + workflow.find(([key]) => key === statusOf(item.story))?.[1] : 'Show on board'}
              </button>}
          </span>;
        })}
      </div>}
      <div className="story-actions" style={{ '--status-color': statusDetails?.[2] } as CSSProperties}>
        {epic && <div className="status-picker">
          <span className="status-picker-icon"><Icon name={status} /></span>
          <select aria-label={'Status for ' + story.id} value={status} disabled={syncing}
            onChange={event => selectStatus(story, event.currentTarget.value)}>
            {workflow.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <span className="status-picker-chevron"><Icon name="down" /></span>
        </div>}
        {renderAssignee(story, story.team, syncing)}
        {renderEstimate(story, syncing)}
      </div>
      {subtasks.length > 0 && <div className="subtask-section">
        <button className="subtask-toggle" type="button" aria-expanded={subtasksExpanded} aria-controls={subtaskListId}
          onClick={() => setSubtaskExpansion(value => ({ ...value, [story.id]: !subtasksExpanded }))}>
          <Icon name="down" /> <strong>Subtasks</strong>
          {collapsedStatus && <span className="subtask-shared-status"
            style={{ '--status-color': collapsedStatus[2] } as CSSProperties}>{collapsedStatus[1]}</span>}
          <span>{subtasks.filter(task => !open(task.status)).length}/{subtasks.length} closed</span>
        </button>
        <ul id={subtaskListId} hidden={!subtasksExpanded}>{subtasks.map(task => renderSubtask(task, story.team))}</ul>
      </div>}
      {(syncing || pendingRanks.includes(story.id)) && <p className="story-status" role="status">
        {syncing ? 'Sending to Jira…' : 'Saving rank to Jira…'}
      </p>}
    </article>;
  }

  const allPending = rosterReleases.flatMap(pending);
  const blockedCount = allPending.filter(blocked).length;
  const releaseStories = release ? storiesOf(release) : [];
  const visibleEpics = release?.epics.filter(epic => epic.stories.some(visible)) ?? [];
  const visibleStories = releaseStories.filter(visible);
  const storiesWithSubtasks = visibleStories.filter(story => visibleSubtasks(story).length);
  const descriptionIds = release ? [
    ...(release.description.trim() ? [release.id + '-detail-description'] : []),
    ...[...visibleEpics, ...visibleStories, ...storiesWithSubtasks.flatMap(visibleSubtasks)]
      .filter(item => item.description?.trim()).map(item => item.id + '-description'),
  ] : [];
  const hasExpandedContent = descriptionIds.some(id => descriptionExpansion[id]) ||
    storiesWithSubtasks.some(subtasksAreExpanded);

  function toggleEpicDetails() {
    const expand = !hasExpandedContent;
    setDescriptionExpansion(previous => ({
      ...previous, ...Object.fromEntries(descriptionIds.map(id => [id, expand])),
    }));
    setSubtaskExpansion(previous => ({
      ...previous, ...Object.fromEntries(storiesWithSubtasks.map(story => [story.id, expand])),
    }));
  }

  return <>
    <header className="topbar">
      <div className="identity"><span className="logo" aria-hidden="true">⊞</span><div><h1>{board.title}</h1><p>{board.subtitle}</p></div></div>
      <div className="sync">
        <ThemeSelect />
        <span role="status">{refreshing ? 'Refreshing…' : error ? error + (snapshot ? ' Showing last snapshot.' : '') : snapshot ? 'Synced ' + new Date(snapshot.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Loading…'}</span>
        <button onClick={refresh} disabled={refreshing}>Refresh <kbd>R</kbd></button>
      </div>
    </header>
    <main>
      <section className="roster-filters" aria-label="Story filters">
        <div className="roster-group" role="group" aria-label="Filter by team">
          {roster.teams.map(team => <button key={team.id} {...filterButton('team', team.id)}>
            {team.name}
          </button>)}
          {teamIds.filter(id => !teamsById.has(id)).map(id =>
            <button key={id} {...filterButton('team', id)}>{id}</button>)}
        </div>
        <span className="roster-separator" aria-hidden="true" />
        <div className="roster-group" role="group" aria-label="Filter by assignee">
          {roster.members.map(member => <button key={member.id} {...filterButton('member', member.id)}
            title={roster.teams.filter(team => team.memberIds.includes(member.id)).map(team => team.name).join(', ')}>
            <span aria-hidden="true">{member.emoji}</span> {member.shortName}
          </button>)}
          {memberIds.filter(id => !membersById.has(id)).map(id =>
            <button key={id} {...filterButton('member', id)}>{id}</button>)}
        </div>
      </section>
      {operationError && <p className="alert" role="alert">{operationError}</p>}
      {snapshot && <Roadmap releases={releases} showEpic={epic => epic.stories.some(visible)} />}
      <section aria-labelledby="map-title">
        <div className="section-heading">
          <div><h2 id="map-title">{board.releaseMap.title}</h2><p>{board.releaseMap.subtitle}</p></div>
          <div className="metrics">
            <span><b>{releases.length}</b> releases</span>
            <button type="button" className="filter-button" aria-pressed={releaseFilter === 'open'}
              onClick={() => setReleaseFilter(releaseFilter === 'open' ? null : 'open')}>
              <b>{allPending.length}</b> open
            </button>
            <button type="button" className="filter-button alert" aria-pressed={releaseFilter === 'blocked'}
              onClick={() => setReleaseFilter(releaseFilter === 'blocked' ? null : 'blocked')}>
              <b>{blockedCount}</b> blocked
            </button>
          </div>
        </div>
        {storageWarning && <p role="status">{storageWarning}</p>}
        <div className="map">
          {releases.map(item => {
            if (item.status === 'done') {
              const selected = item.id === release?.id;
              return <article id={item.id} key={item.id} className={'tile completed-tile' + (selected ? ' selected' : '')}>
                <button type="button" className="tile-open" aria-pressed={selected}
                  aria-controls={selected ? 'release-detail' : undefined} onClick={() => setActive({ id: item.id, completed: true })}>
                  {item.name}
                </button>
              </article>;
            }
            const openStories = pending(item);
            const blocks = openStories.filter(blocked).length;
            const matching = storiesOf(item).filter(visible);
            const participants = releaseParticipants(item, membersById);
            const closed = matching.length - openStories.length;
            const selected = item.id === release?.id;
            const openRelease = () => setActive({ id: item.id, completed: false });
            return <article id={item.id} key={item.id} className={'tile' + (selected ? ' selected' : '')}
              onClick={event => {
                if (!(event.target instanceof Element) || !event.target.closest('button, a')) openRelease();
              }}>
              <div className="tile-top"><JiraLink issue={item.id} />{blocks > 0 && <span className="block-badge">! {blocks} blocked</span>}</div>
              <button type="button" className="tile-open" aria-pressed={selected}
                aria-controls={selected ? 'release-detail' : undefined} onClick={openRelease}>{item.name}</button>
              {item.description.trim() && <DescriptionPreview id={item.id + '-description'} text={item.description} />}
              {participants.length > 0 && <span className="release-people">
                {participants.map(([id, { name, emoji }]) => <button key={id} {...filterButton('member', id)}>
                  {emoji && <span aria-hidden="true">{emoji}{' '}</span>}{name}
                </button>)}
              </span>}
              <span className="counts">
                {[...new Set(matching.map(story => story.team))].map(id =>
                  <button key={id} {...filterButton('team', id, 'team')} style={{ '--team': teamColor(id) } as CSSProperties}>
                    {teamName(id)} <b>{openStories.filter(story => story.team === id).length}</b>
                  </button>)}
              </span>
              <span className="progress-row"><progress value={closed} max={matching.length} aria-label="Closed stories" /><span>{closed}/{matching.length} closed</span></span>
            </article>;
          })}
          {!releases.length && <p>{snapshot ? 'No releases match these filters.' : error ? 'Use Refresh to try again.' : 'Loading releases…'}</p>}
        </div>
        <div className="jira-read-logs">
          <JiraReadLog title="Initial Jira requests" entries={initialReadLog} />
          {latestReadLog.length > 0 && <JiraReadLog title="Latest refresh requests" entries={latestReadLog} />}
        </div>
        <p className="refresh-note">Auto-refresh every minute</p>
      </section>
      {release && <section className="inspector" id="release-detail" aria-labelledby="release-title">
        <div className="section-heading">
          <div className="release-heading">
            {view === 'workflow' && <span className="eyebrow"><JiraLink issue={release.id} /></span>}
            <h2 id="release-title">
              {view === 'epics' && <><JiraLink issue={release.id} />{' '}</>}
              {release.name}
            </h2>
            {renderDescription(release, '-detail-description')}
          </div>
          <div className="controls">
            {view === 'epics' && <button type="button" onClick={toggleEpicDetails}
              disabled={!descriptionIds.length && !storiesWithSubtasks.length}>
              {hasExpandedContent ? 'Collapse All' : 'Expand All'}
            </button>}
            <div className="switch" aria-label="Release view">
              <button aria-pressed={view === 'epics'} onClick={() => setView('epics')}>Epics</button>
              <button aria-pressed={view === 'workflow'} onClick={() => setView('workflow')}>Workflow</button>
            </div>
          </div>
        </div>
        {view === 'epics' ? <div className="epic-grid">
          {visibleEpics.map(epic => <section className="lane" key={epic.id} onDragLeave={dropTarget?.id ? leaveDropLane : undefined}>
            <p className="eyebrow"><JiraLink issue={epic.id} /> · <button {...filterButton('team', epic.team, 'team')}
              style={{ '--team': teamColor(epic.team) } as CSSProperties}>{teamName(epic.team)}</button></p>
            <h3>{epic.title}</h3>
            {renderDescription(epic)}
            {epic.stories.filter(visible).map(story => {
              const placement = dropTarget?.id === story.id ? dropTarget.placement : undefined;
              const preview = placement && renderDropPreview('Drop ' + placement + ' ' + story.id,
                event => handleDrop(event, epic, story, placement));
              return <Fragment key={story.id}>
                {placement === 'before' && preview}
                {renderStory(story, epic)}
                {placement === 'after' && preview}
              </Fragment>;
            })}
          </section>)}
        </div> : <div className="workflow">
          {workflow.map(([key, label]) => {
            const targeted = dropTarget?.lane === key;
            const items = releaseStories.filter(story => statusOf(story) === key && visible(story));
            return <section className="lane" key={key} data-status={key} data-empty={items.length === 0 || undefined} data-drop-lane={targeted || undefined}
              onDragOver={event => handleWorkflowDrop(event, key)} onDrop={event => handleWorkflowDrop(event, key)}
              onDragLeave={targeted ? leaveDropLane : undefined}>
              <h3>{label} <span>{items.length}</span></h3>
              {targeted && renderDropPreview('Drop to move to ' + label)}
              {items.map(story => renderStory(story))}
            </section>;
          })}
        </div>}
      </section>}
      {snapshot && <details className="jira-activity">
        <summary>Simulated Jira activity ({activity.length})</summary>
        {snapshot.activityError && <p className="alert">Could not load Jira audit records. {snapshot.activityError}</p>}
        {activity.length > 0 ? <ol>{activity.map((entry, index) => <li key={entry.id ?? index}>
          {[entry.objectItem, ...(entry.associatedItems ?? [])].flatMap(item =>
            item?.typeName === 'ISSUE' && item.name ? [<Fragment key={item.name}><JiraLink issue={item.name} />{' '}</Fragment>] : [])}
          {entry.summary}
          <small>{entry.description}{entry.created && ' · ' + new Date(entry.created).toLocaleString()}</small>
        </li>)}</ol> : !snapshot.activityError && <p>Saved changes will appear here after the simulator responds.</p>}
      </details>}
    </main>
  </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Standup root element is missing.');
const issueRoute = window.location.pathname.match(/^\/browse\/([A-Z]+-\d+)\/?$/i);
createRoot(root).render(issueRoute ? <JiraIssuePage issueKey={issueRoute[1].toUpperCase()} /> : <App />);
