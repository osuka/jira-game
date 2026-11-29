import { createClient } from 'jira.js/core';
import { assignIssue, doTransition, editIssue, getAuditRecords, getFilter, getIssue, getTransitions, searchIssuesPost, updateFilter } from 'jira.js/cloud';
import type { AuditRecord, Document, Issue, IssueFields } from 'jira.js/cloud/models';
import { rankIssues } from 'jira.js/agile';
import { workflow } from './workflow';
import type { Status } from './workflow';
import type { Backlog, Epic, Story, Subtask } from './model';
import { storyPointsField } from './model';
import type { StoryPointOption } from './model';
import { jqlValues, parseReleaseJql, releaseJql } from './jira-filter';
import type { FilterSelection } from './jira-filter';

export interface JiraReadEntry {
  order: number;
  label: string;
  method: string;
  path: string;
  body?: object;
  status?: number;
  duration?: number;
  error?: string;
  issueKeys?: string[];
  filterJql?: string;
}

export interface JiraReadTrace {
  nextOrder: number;
  report: (entry: JiraReadEntry) => void;
}

const options = () => ({ signal: AbortSignal.timeout(10_000) });

function client(trace?: JiraReadTrace, label = '') {
  return createClient({
    host: window.location.origin,
    fetch: async (url, init) => {
      const target = new URL(url);
      const path = target.pathname + target.search;
      // Jira credentials are supplied by the Vite proxy.
      if (!trace) return fetch('/jira' + path, { ...init, cache: 'no-store' });
      const entry: JiraReadEntry = {
        order: ++trace.nextOrder, label, method: init.method ?? 'GET', path,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      const started = performance.now();
      trace.report(entry);
      try {
        const response = await fetch('/jira' + path, { ...init, cache: 'no-store' });
        const duration = performance.now() - started;
        const payload: { issues?: Issue[]; jql?: string; errorMessages?: string[] } | null =
          await response.clone().json().catch(() => null);
        trace.report({
          ...entry, duration, status: response.status,
          issueKeys: payload?.issues?.flatMap(issue => issue.key ?? []),
          filterJql: payload?.jql,
          error: response.ok ? undefined : payload?.errorMessages?.[0] ?? response.statusText,
        });
        return response;
      } catch (error) {
        trace.report({ ...entry, duration: performance.now() - started,
          error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    },
  });
}

const jira = () => client();

export function textOf(node?: Document | null | string): string {
  if (typeof node === 'string') return node;
  function read(value: unknown): string {
    if (!value || typeof value !== 'object') return '';
    const item = value as { type?: string; text?: string; content?: unknown[] };
    if (item.type === 'hardBreak') return '\n';
    return item.text ?? item.content?.map(read).join(item.type === 'doc' ? '\n' : '') ?? '';
  }
  return read(node);
}

async function searchIssues(jql: string, label: string, trace?: JiraReadTrace): Promise<Issue[]> {
  const issues: Issue[] = [];
  const searchClient = client(trace, label);
  let token: string | undefined;
  do {
    const page = await searchIssuesPost(searchClient, {
      jql,
      fields: ['issuetype', 'summary', 'description', 'duedate', 'resolutiondate', 'parent', 'status', 'assignee', 'issuelinks', 'customfield_10010', storyPointsField],
      maxResults: 50,
      nextPageToken: token,
    }, options());
    issues.push(...(page.issues ?? []));
    token = page.isLast ? undefined : page.nextPageToken ?? undefined;
  } while (token);

  return issues;
}

export async function fetchActivity(trace?: JiraReadTrace) {
  const audit = client(trace, 'Jira audit records');
  const records: AuditRecord[] = [];
  for (;;) {
    const page = await getAuditRecords(audit, { offset: records.length, limit: 100 }, options());
    const batch = page.records ?? [];
    records.push(...batch);
    if (!batch.length || records.length >= (page.total ?? records.length)) return records;
  }
}

export async function fetchFilter(filterId: number, trace?: JiraReadTrace) {
  const saved = await getFilter(client(trace, 'Saved release filter'), { id: filterId }, options());
  const selection = saved.jql && parseReleaseJql(saved.jql);
  if (!selection) throw new Error('The standup release filter has unsupported JQL.');
  return selection;
}

export async function saveFilter(filterId: number, selection: FilterSelection) {
  const current = await getFilter(jira(), { id: filterId }, options());
  await updateFilter(jira(), { id: filterId, body: { name: current.name, jql: releaseJql(selection) } }, options());
}

export function fetchIssue(issueIdOrKey: string) {
  return getIssue(jira(), { issueIdOrKey }, options());
}

async function fetchChildren(parents: Issue[], label: string, trace?: JiraReadTrace) {
  const keys = parents.flatMap(item => item.key ?? []);
  return keys.length
    ? searchIssues('parent in (' + jqlValues(keys) + ') ORDER BY Rank ASC', label, trace)
    : [];
}

export async function fetchBacklog(filterId: number, trace?: JiraReadTrace): Promise<Backlog> {
  const roots = await searchIssues('filter = ' + filterId + ' ORDER BY Rank ASC', 'Releases', trace);
  const epics = await fetchChildren(roots, 'Epics for releases', trace);
  const stories = await fetchChildren(epics, 'Stories for epics', trace);
  const subtasks = await fetchChildren(stories, 'Subtasks for stories', trace);
  const issues = [...roots, ...epics, ...stories, ...subtasks];
  const releases: Backlog['releases'] = [];
  const epicsByRelease = new Map<string, Epic[]>();
  const storiesByEpic = new Map<string, Story[]>();
  const subtasksByStory = new Map<string, Subtask[]>();
  for (const { key, fields } of issues) {
    if (!key || fields?.issuetype?.name !== 'REL') continue;
    const release = { id: key, name: fields.summary ?? key, dueDate: fields.duedate, description: textOf(fields.description),
      status: statusOf(fields), resolvedAt: fields.resolutiondate ? new Date(fields.resolutiondate).toISOString() : null, epics: [] };
    releases.push(release);
    epicsByRelease.set(key, release.epics);
  }
  for (const { key, fields } of issues) {
    if (!key || fields?.issuetype?.name !== 'Epic') continue;
    const epics = fields.parent?.key && epicsByRelease.get(fields.parent.key);
    if (!epics) continue;
    const epic: Epic = {
      id: key, title: fields.summary ?? key, dueDate: fields.duedate, description: textOf(fields.description),
      team: typeof fields.customfield_10010 === 'string' ? fields.customfield_10010 : '',
      owner: fields.assignee?.displayName, assigneeId: fields.assignee?.accountId, stories: [],
    };
    epics.push(epic);
    storiesByEpic.set(key, epic.stories);
  }
  for (const issue of issues) {
    const { key, fields } = issue;
    if (!key || fields?.issuetype?.name !== 'Story' || !fields.parent?.key) continue;
    const story: Story = {
      ...readTask(issue),
      team: typeof fields.customfield_10010 === 'string' ? fields.customfield_10010 : '', subtasks: [],
      dependencies: (fields.issuelinks ?? []).flatMap(link => link.type?.name === 'Blocks' ? link.inwardIssue?.key ?? [] : []),
    };
    storiesByEpic.get(fields.parent.key)?.push(story);
    if (story.subtasks) subtasksByStory.set(key, story.subtasks);
  }
  for (const issue of issues) {
    const { fields } = issue;
    if (!fields?.issuetype?.subtask || !fields.parent?.key) continue;
    subtasksByStory.get(fields.parent.key)?.push(readTask(issue));
  }
  return { releases };
}

export function readStoryPoints(issue: Issue) {
  const points: unknown = issue.fields?.[storyPointsField];
  return typeof points === 'number' ? points : undefined;
}

function statusOf(fields: IssueFields) {
  return workflow.find(([, label]) => label === fields.status?.name)?.[0];
}

function readTask(issue: Issue): Subtask {
  const { key: id, fields } = issue;
  if (!id || !fields) throw new Error('Jira returned a task without its key or fields.');
  const status = statusOf(fields);
  if (!status) throw new Error('Unmapped Jira status for ' + id + '.');
  return { id, title: fields.summary ?? id, description: textOf(fields.description), status,
    owner: fields.assignee?.displayName, assigneeId: fields.assignee?.accountId, storyPoints: readStoryPoints(issue) };
}

export async function transitionStory(issueIdOrKey: string, to: Status) {
  const instance = jira();
  const { transitions } = await getTransitions(instance, { issueIdOrKey }, options());
  const label = workflow.find(([key]) => key === to)?.[1];
  const transition = transitions?.find(item => item.to?.name === label && item.isAvailable !== false);
  if (!transition?.id) throw new Error('Jira has no available transition to ' + label + '.');
  await doTransition(instance, { issueIdOrKey, transition: { id: transition.id } }, options());
}

export function assignTask(issueIdOrKey: string, accountId: string | null) {
  return assignIssue(jira(), { issueIdOrKey, accountId }, options());
}

export function estimateTask(issueIdOrKey: string, estimate: StoryPointOption) {
  return editIssue(jira(), { issueIdOrKey, fields: { [storyPointsField]: estimate } }, options());
}

export function rankTask(issue: string, anchor: string, placement: 'before' | 'after') {
  return rankIssues(jira(), {
    issues: [issue],
    ...(placement === 'before' ? { rankBeforeIssue: anchor } : { rankAfterIssue: anchor }),
  }, options());
}
