import { timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workflow } from '../src/workflow';
import { addDays, addMonths, dateKey, todayDate } from '../src/calendar';
import { jiraAuthorization, jiraPort, jiraUser } from './settings';
import roster from '../config/roster.json';
import board from '../config/board.json';
import type { AuditRecord, AuditRecords } from 'jira.js/cloud/models';
import { allReleases, parseReleaseJql, releaseJql, releaseParticipantField, releaseTeamField } from '../src/jira-filter';
import type { FilterSelection } from '../src/jira-filter';

import { infiniteStoryPoints, storyPointOptions, storyPointsField } from '../src/model';
import type { Assignment, Backlog, Epic, JiraIssue, JiraIssueFields, JiraIssueLink, Release, Subtask, JiraActivity } from '../src/model';

type SeedRelease = Omit<Release, 'epics'> & {
  dueInDays: number;
  resolvedInDays?: number;
  epics: (Epic & { dueInDays?: number })[];
};

type SimulatorState = Backlog & { selection?: FilterSelection; activity?: JiraActivity[] };
const filterId = String(board.filterId);
const filterPath = '/rest/api/3/filter/' + filterId;
const filterInfo = (selection: FilterSelection) => ({ id: filterId, name: 'Standup releases', jql: releaseJql(selection) });

const seedPath = new URL('./seed-data.json', import.meta.url);
const defaultPath = fileURLToPath(new URL('../.jira-local/state.json', import.meta.url));
const credential = Buffer.from(jiraAuthorization);
const statuses = workflow.map(([key, name], index) => ({ key, name, id: String(10001 + index) }));
const transitions = statuses.map(({ id, name }, index) => ({ id: String(11 + index), name, to: { id, name } }));
const membersById = new Map(roster.members.map(member => [member.id, member]));
const membersByName = new Map(roster.members.map(member => [member.shortName, member]));

function send(status: number, body?: unknown, headers: HeadersInit = {}): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Cache-Control', 'no-store');
  return body === undefined
    ? new Response(null, { status, headers: responseHeaders })
    : Response.json(body, { status, headers: responseHeaders });
}

class JiraError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function fail(status: number, message: string): never {
  throw new JiraError(status, message);
}

async function json(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    fail(400, 'Invalid JSON body.');
  }
  fail(400, 'Expected a JSON object.');
}

function document(text?: string) {
  return text ? {
    type: 'doc', version: 1,
    content: text.split(/\r?\n/).map(line => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  } : null;
}

function issue(key: string, type: 'REL' | 'Epic' | 'Story' | 'Subtask', fields: Omit<JiraIssueFields, 'issuetype'>): JiraIssue {
  const number = key.split('-')[1];
  const base = { REL: 10000, Epic: 20000, Story: 30000, Subtask: 40000 }[type];
  return { id: String(base + Number(number)), key, fields: { issuetype: { name: type, subtask: type === 'Subtask' }, ...fields } };
}

function assigneeOf({ assigneeId, owner }: Assignment): JiraIssueFields['assignee'] {
  const member = assigneeId ? membersById.get(assigneeId) : owner && membersByName.get(owner);
  const accountId = assigneeId || (member && member.id);
  return accountId ? { accountId, displayName: (member && member.shortName) || owner } : null;
}

function storiesOf(data: Backlog) {
  return data.releases.flatMap(release => release.epics.flatMap(epic => epic.stories));
}

function taskFor(data: Backlog, key: string) {
  for (const story of storiesOf(data)) {
    if (story.id === key) return story;
    const subtask = story.subtasks?.find(task => task.id === key);
    if (subtask) return subtask;
  }
  fail(404, 'Task not found.');
}

function issueStatus(task: { id: string; status?: Subtask['status'] }) {
  const status = statuses.find(item => item.key === task.status);
  if (!status) throw new Error('Invalid saved status for ' + task.id);
  return { id: status.id, name: status.name };
}

function estimatedIssue(item: JiraIssue, task: Subtask): JiraIssue {
  item.fields[storyPointsField] = task.storyPoints ?? null;
  return item;
}

function issueLinks(state: Backlog, issues: JiraIssue[], origin: string) {
  const type = {
    id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks',
    self: origin + '/rest/api/3/issueLinkType/10000',
  };
  const byKey = new Map(issues.map(item => [item.key, item]));
  const links: JiraIssueLink[] = [];
  const linkedIssue = ({ id, key, fields: { status, summary, issuetype } }: JiraIssue) => ({
    id, key, self: origin + '/rest/api/3/issue/' + key, fields: { status, summary, issuetype },
  });

  // Link IDs remain stable when stories are reranked.
  const stories = storiesOf(state).sort((a, b) => a.id.localeCompare(b.id));
  for (const story of stories) {
    const blocked = byKey.get(story.id)!;
    blocked.fields.issuelinks ??= [];
    for (const key of [...new Set(story.dependencies)].sort()) {
      const blocker = byKey.get(key);
      if (!blocker) continue;
      const id = String(10000 + links.length);
      const link = { id, self: origin + '/rest/api/3/issueLink/' + id, type };
      const inwardIssue = linkedIssue(blocker);
      const outwardIssue = linkedIssue(blocked);
      blocked.fields.issuelinks.push({ ...link, inwardIssue });
      (blocker.fields.issuelinks ??= []).push({ ...link, outwardIssue });
      links.push({ ...link, inwardIssue, outwardIssue });
    }
  }
  return { type, links };
}

function releaseIssue(release: Release) {
  const stories = release.epics.flatMap(epic => epic.stories);
  const teamIds = [...new Set(stories.map(story => story.team))];
  const memberIds = [...new Set(stories.flatMap(story => [story, ...(story.subtasks ?? [])])
    .flatMap(task => assigneeOf(task)?.accountId ?? []))];
  return issue(release.id, 'REL', {
    summary: release.name, duedate: release.dueDate, description: document(release.description),
    resolutiondate: release.resolvedAt, status: issueStatus(release),
    ['customfield_' + releaseTeamField]: teamIds.map(value => ({ value })),
    ['customfield_' + releaseParticipantField]: memberIds.map(accountId => ({ accountId })),
  });
}

function issueList(state: Backlog): JiraIssue[] {
  return state.releases.flatMap(release => [
    releaseIssue(release),
    ...release.epics.flatMap(epic => [
      issue(epic.id, 'Epic', { summary: epic.title, duedate: epic.dueDate, description: document(epic.description), parent: { key: release.id }, customfield_10010: epic.team, assignee: assigneeOf(epic) }),
      ...epic.stories.flatMap(story => [
        estimatedIssue(issue(story.id, 'Story', {
          summary: story.title, description: document(story.description), parent: { key: epic.id }, customfield_10010: story.team,
          status: issueStatus(story),
          assignee: assigneeOf(story),
        }), story),
        ...(story.subtasks ?? []).map(task => estimatedIssue(issue(task.id, 'Subtask', {
          summary: task.title, description: document(task.description), parent: { key: story.id }, status: issueStatus(task), assignee: assigneeOf(task),
        }), task)),
      ]),
    ]),
  ]);
}

export async function startJira({ port = jiraPort, storage = process.env.JIRA_STATE_FILE ?? defaultPath } = {}) {
  const file = resolve(storage);
  async function save(state: SimulatorState) {
    await mkdir(dirname(file), { recursive: true });
    const temporary = file + '.tmp';
    await writeFile(temporary, JSON.stringify(state, null, 2) + '\n');
    await rename(temporary, file);
  }

  const seed: { releases: SeedRelease[] } = JSON.parse(await readFile(seedPath, 'utf8'));
  const today = todayDate();
  const sampleDueDate = (offset: number) => dateKey(addDays(today, offset));
  const sampleRelease = ({ dueInDays, resolvedInDays, epics, ...release }: SeedRelease): Release => ({
    ...release, status: release.status ?? 'todo', dueDate: sampleDueDate(dueInDays),
    resolvedAt: resolvedInDays === undefined ? null : sampleDueDate(resolvedInDays) + 'T12:00:00.000Z',
    epics: epics.map(({ dueInDays: offset, ...epic }) => ({
      ...epic, dueDate: offset === undefined ? null : sampleDueDate(offset),
    })),
  });
  let state: SimulatorState;
  let changed = false;
  try {
    state = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    state = { releases: seed.releases.map(sampleRelease) };
    changed = true;
  }

  // Fill new sample fields in older saves while preserving existing edits.
  const sampleStories = new Map(storiesOf(seed).map(story => [story.id, story]));
  const sampleReleases = new Map(seed.releases.map(release => [release.id, release]));
  for (const sample of seed.releases) {
    if (!state.releases.some(release => release.id === sample.id)) {
      state.releases.push(sampleRelease(sample));
      changed = true;
    }
  }
  for (const release of state.releases) {
    const sample = sampleReleases.get(release.id);
    if (release.status === undefined) {
      release.status = sample?.status ?? 'todo';
      changed = true;
    }
    if (release.status === 'done' && release.resolvedAt === undefined && sample?.resolvedInDays !== undefined) {
      release.resolvedAt = sampleRelease(sample).resolvedAt;
      changed = true;
    }
    if (!sample) continue;
    if (release.dueDate === undefined) {
      release.dueDate = sampleDueDate(sample.dueInDays);
      changed = true;
    }
    // Older fixtures contain only the opening sentence of the release description.
    if (!release.description || release.description === sample.description.split('\n\n')[0]) {
      release.description = sample.description;
      changed = true;
    }
    const sampleEpics = new Map(sample.epics.map(epic => [epic.id, epic]));
    for (const epic of release.epics) {
      const sampleEpic = sampleEpics.get(epic.id);
      if (!sampleEpic) continue;
      if (epic.dueDate === undefined) {
        epic.dueDate = sampleEpic.dueInDays === undefined ? null : sampleDueDate(sampleEpic.dueInDays);
        changed = true;
      }
      if (epic.description === undefined && sampleEpic.description !== undefined) {
        epic.description = sampleEpic.description;
        changed = true;
      }
    }
  }
  for (const story of storiesOf(state)) {
    const sample = sampleStories.get(story.id);
    if ('blocker' in story) {
      delete story.blocker;
      changed = true;
    }
    if (story.subtasks === undefined && sample?.subtasks?.length) {
      story.subtasks = structuredClone(sample.subtasks);
      changed = true;
    }
    const sampleTasks = new Map([sample, ...(sample?.subtasks ?? [])].flatMap(task => task ? [[task.id, task]] : []));
    for (const task of [story, ...(story.subtasks ?? [])]) {
      const sampleTask = sampleTasks.get(task.id);
      if (task.description === undefined && sampleTask?.description !== undefined) {
        task.description = sampleTask.description;
        changed = true;
      }
      const savedPoints: unknown = task.storyPoints;
      if (savedPoints === 'infinite') {
        task.storyPoints = infiniteStoryPoints;
        changed = true;
      } else if (savedPoints === undefined && sampleTask?.storyPoints !== undefined) {
        task.storyPoints = sampleTask.storyPoints;
        changed = true;
      }
    }
  }
  if (changed) await save(state);

  let writes = Promise.resolve();
  function mutate(request: JiraActivity['request'], issues: string[], responseStatus: number,
    update: (data: SimulatorState) => string) {
    const operation = writes.then(async () => {
      const next = structuredClone(state);
      const summary = update(next);
      (next.activity ??= []).unshift({ request, issues, summary, responseStatus, at: new Date().toISOString() });
      await save(next);
      state = next;
    });
    writes = operation.catch(() => {});
    return operation;
  }

  function epicFor(data: Backlog, key: string) {
    return data.releases.flatMap(release => release.epics).find(epic => epic.stories.some(story => story.id === key));
  }

  function search(jql: unknown, issues: JiraIssue[]) {
    if (jql === undefined || jql === 'ORDER BY Rank ASC') return issues;
    if (jql === 'filter = ' + filterId + ' ORDER BY Rank ASC') {
      const { teamIds, memberIds } = state.selection ?? allReleases;
      const cutoff = dateKey(addMonths(todayDate(), -3));
      const keys = new Set(state.releases.filter(release => {
        const completedOn = (release.resolvedAt ?? release.dueDate)?.slice(0, 10);
        if (release.status === 'done' && completedOn && completedOn < cutoff) return false;
        if (!teamIds.length && !memberIds.length) return true;
        return release.epics.some(epic => epic.stories.some(story =>
          (!teamIds.length || teamIds.includes(story.team)) &&
          (!memberIds.length || [story, ...(story.subtasks ?? [])].some(task => {
            const id = assigneeOf(task)?.accountId;
            return id !== undefined && memberIds.includes(id);
          }))));
      }).map(release => release.id));
      return issues.filter(issue => issue.fields.issuetype.name === 'REL' && keys.has(issue.key));
    }
    const parents = typeof jql === 'string' && /^parent in \(("[-A-Z0-9]+"(?:, "[-A-Z0-9]+")*)\) ORDER BY Rank ASC$/.exec(jql);
    if (parents) {
      const keys = new Set<string>(JSON.parse('[' + parents[1] + ']'));
      return issues.filter(issue => keys.has(issue.fields.parent?.key ?? ''));
    }
    fail(400, 'Unsupported JQL. Use the standup filter or a parent query.');
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    maxRequestBodySize: 65536,
    async fetch(request) {
      await Bun.sleep(140 + Math.floor(Math.random() * 140));
      try {
        const provided = Buffer.from(request.headers.get('authorization') ?? '');
        if (provided.length !== credential.length || !timingSafeEqual(provided, credential)) {
          fail(401, 'Authentication required.');
        }
        const { origin, pathname, searchParams } = new URL(request.url);
        const method = request.method;
        if (method === 'GET' && pathname === '/rest/api/3/myself') {
          return send(200, { accountId: jiraUser, emailAddress: jiraUser, displayName: 'Local Jira user', active: true });
        }
        if (method === 'GET' && pathname === '/rest/api/3/auditing/record') {
          const activity = state.activity ?? [];
          const offset = Number(searchParams.get('offset') ?? 0);
          const limit = Number(searchParams.get('limit') ?? 100);
          if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
            fail(400, 'Invalid audit pagination.');
          }
          const pageSize = Math.min(limit, 1000);
          const result: Omit<AuditRecords, 'records'> & { records: (Omit<AuditRecord, 'created'> & { created: string })[] } = {
            offset, limit: pageSize, total: activity.length,
            records: activity.slice(offset, offset + pageSize).map((entry, index) => ({
              id: activity.length - offset - index,
              created: entry.at,
              authorAccountId: jiraUser,
              category: 'standup',
              summary: entry.summary,
              description: entry.request.method + ' ' + entry.request.path + ' · ' + entry.responseStatus,
              associatedItems: entry.issues.map(name => ({ name, typeName: 'ISSUE' })),
            })),
          };
          return send(200, result);
        }
        if (pathname === filterPath) {
          if (method === 'GET') return send(200, filterInfo(state.selection ?? allReleases));
          if (method === 'PUT') {
            const body = await json(request);
            const selection = typeof body.jql === 'string' && parseReleaseJql(body.jql);
            if (!selection) fail(400, 'Unsupported standup filter.');
            await mutate({ method, path: pathname, body }, [], 200, data => {
              data.selection = selection;
              return 'Updated standup release filter';
            });
            return send(200, filterInfo(selection));
          }
        }
        if (pathname === '/rest/api/3/search/jql' && ['GET', 'POST'].includes(method)) {
          const query = method === 'GET' ? Object.fromEntries(searchParams) : await json(request);
          if (!query || typeof query !== 'object') fail(400, 'Invalid search request.');
          const allIssues = issueList(state);
          issueLinks(state, allIssues, origin);
          const issues = search(query.jql, allIssues);
          const start = Number(query.nextPageToken ?? 0);
          const limit = Number(query.maxResults ?? 50);
          if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1) fail(400, 'Invalid pagination.');
          const selectedFields = typeof query.fields === 'string' ? query.fields.split(',') : query.fields;
          const page = issues.slice(start, start + Math.min(limit, 100)).map(item => ({
            ...item,
            fields: Array.isArray(selectedFields) && !selectedFields.includes('*all')
              ? Object.fromEntries(Object.entries(item.fields).filter(([key]) => selectedFields.includes(key)))
              : item.fields,
          }));
          const end = start + page.length;
          const isLast = end >= issues.length;
          return send(200, { issues: page, isLast, ...(isLast ? {} : { nextPageToken: String(end) }) });
        }
        const linkMatch = pathname.match(/^\/rest\/api\/3\/issueLink\/([^/]+)$/);
        if (method === 'GET' && (linkMatch || pathname === '/rest/api/3/issueLinkType')) {
          const { links, type } = issueLinks(state, issueList(state), origin);
          if (!linkMatch) return send(200, { issueLinkTypes: [type] });
          const link = links.find(link => link.id === linkMatch[1]);
          if (!link) fail(404, 'Issue link not found.');
          return send(200, link);
        }
        const match = pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(?:\/(transitions|assignee))?$/);
        if (match) {
          const identifier = decodeURIComponent(match[1]);
          const issues = issueList(state);
          const item = issues.find(item => item.key === identifier || item.id === identifier);
          if (!item) fail(404, 'Issue not found.');
          if (method === 'GET' && !match[2]) {
            issueLinks(state, issues, origin);
            return send(200, item);
          }
          if (method === 'PUT' && !match[2]) {
            const body = await json(request);
            const { fields } = body;
            const points = fields && typeof fields === 'object' && storyPointsField in fields
              ? fields[storyPointsField] : undefined;
            const estimate = storyPointOptions.find(option => option === points);
            if (estimate === undefined) fail(400, 'Invalid story point estimate.');
            await mutate({ method, path: pathname, body }, [item.key], 204, data => {
              const task = taskFor(data, item.key);
              if (task.storyPoints !== undefined && task.storyPoints !== estimate) {
                fail(409, 'This task already has an estimate. Refresh the board to see it.');
              }
              task.storyPoints = estimate;
              return 'Estimated at ' + (estimate > 8 ? '∞' : estimate) + ' story points';
            });
            return send(204);
          }
          if (match[2] === 'assignee' && method === 'PUT') {
            const body = await json(request);
            const { accountId } = body;
            const member = typeof accountId === 'string' ? membersById.get(accountId) : undefined;
            if (accountId !== null && !member) fail(400, 'Select a roster member or use null to unassign.');
            await mutate({ method, path: pathname, body }, [item.key], 204, data => {
              const task = taskFor(data, item.key);
              task.assigneeId = member?.id;
              task.owner = member?.shortName;
              return member ? 'Assigned to ' + member.shortName : 'Unassigned';
            });
            return send(204);
          }
          if (match[2] === 'transitions' && method === 'GET') {
            const status = item.fields.status;
            return send(200, { transitions: status ? transitions.filter(transition => transition.to.id !== status.id) : [] });
          }
          if (match[2] === 'transitions' && method === 'POST') {
            const body = await json(request);
            const transition = body.transition;
            const id = transition && typeof transition === 'object' && 'id' in transition ? transition.id : undefined;
            const target = transitions.findIndex(item => item.id === id);
            if (target < 0 || !item.fields.status) fail(400, 'Invalid transition.');
            await mutate({ method, path: pathname, body }, [item.key], 204, data => {
              const release = data.releases.find(release => release.id === item.key);
              const task = release ?? taskFor(data, item.key);
              const previous = issueStatus(task).name;
              const next = statuses[target];
              if (release && next.key !== release.status) {
                release.resolvedAt = next.key === 'done' ? new Date().toISOString() : null;
              }
              task.status = next.key;
              return previous + ' → ' + next.name;
            });
            return send(204);
          }
        }
        if (method === 'PUT' && pathname === '/rest/agile/1.0/issue/rank') {
          const body = await json(request);
          const { issues, rankBeforeIssue, rankAfterIssue } = body;
          const anchor = rankBeforeIssue ?? rankAfterIssue;
          if (!Array.isArray(issues) || !issues.every(key => typeof key === 'string') || !issues.length || issues.length > 50 ||
              new Set(issues).size !== issues.length || typeof anchor !== 'string' ||
              Boolean(rankBeforeIssue) === Boolean(rankAfterIssue) || issues.includes(anchor)) fail(400, 'Invalid rank request.');
          await mutate({ method, path: pathname, body }, issues, 204, data => {
            const epic = epicFor(data, anchor);
            if (!epic) fail(400, 'Ranked stories must belong to the same epic.');
            const selected = issues.map(key => {
              const story = epic.stories.find(story => story.id === key);
              if (!story) fail(400, 'Ranked stories must belong to the same epic.');
              return story;
            });
            const remaining = epic.stories.filter(story => !issues.includes(story.id));
            remaining.splice(remaining.findIndex(story => story.id === anchor) + (rankAfterIssue ? 1 : 0), 0, ...selected);
            epic.stories = remaining;
            return 'Ranked ' + (rankAfterIssue ? 'after ' : 'before ') + anchor + ' in ' + epic.id;
          });
          return send(204);
        }
        fail(404, 'Endpoint not found.');
      } catch (error) {
        if (!(error instanceof JiraError)) console.error(error);
        const status = error instanceof JiraError ? error.status : 500;
        const message = error instanceof JiraError ? error.message : 'Local Jira request failed.';
        const headers = status === 401 ? { 'WWW-Authenticate': 'Basic realm="Local Jira"' } : undefined;
        return send(status, { errorMessages: [message], errors: {} }, headers);
      }
    },
  });
  console.log('Local Jira API listening at ' + server.url);
  return server;
}

if (import.meta.main) await startJira();
