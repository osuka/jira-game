import type { Document, Issue, IssueFields, IssueLink } from 'jira.js/cloud/models';
import { releaseParticipantField, releaseTeamField } from './jira-filter';
import type { Status } from './workflow';

const releaseTeamFieldKey = `customfield_${releaseTeamField}` as const;
const releaseParticipantFieldKey = `customfield_${releaseParticipantField}` as const;

export const storyPointsField = 'customfield_10016';
export const infiniteStoryPoints = 13;
export const storyPointOptions = [1, 2, 3, 5, 8, infiniteStoryPoints] as const;
export type StoryPointOption = (typeof storyPointOptions)[number];

export function formatStoryPoints(points: number | 'infinite'): number | '∞' {
  // Older browser snapshots and activity entries can still contain the legacy string.
  return points === 'infinite' || points > 8 ? '∞' : points;
}

export interface Assignment {
  assigneeId?: string;
  owner?: string;
}

export interface Subtask extends Assignment {
  id: string;
  title: string;
  description?: string;
  status: Status;
  storyPoints?: number;
}

export interface Story extends Subtask {
  team: string;
  subtasks?: Subtask[];
  dependencies: string[];
}

export interface Epic extends Assignment {
  id: string;
  dueDate?: string | null;
  title: string;
  description?: string;
  team: string;
  stories: Story[];
}

export interface Release {
  id: string;
  dueDate?: string | null;
  name: string;
  description: string;
  status?: Status;
  resolvedAt?: string | null;
  epics: Epic[];
}

export interface Backlog {
  releases: Release[];
}

export interface RosterMember {
  id: string;
  shortName: string;
  emoji?: string;
}

export interface Roster {
  members: RosterMember[];
  teams: { id: string; name: string; memberIds: string[]; color?: string }[];
}

export interface JiraActivity {
  issues: string[];
  summary: string;
  request: { method: 'POST' | 'PUT'; path: string; body: object };
  responseStatus: number;
  at: string;
}

// Simulator wire types keep required fixture fields and unparsed timestamps explicit.
export type JiraIssueFields = Partial<Pick<IssueFields, 'duedate' | 'parent' | 'status' | 'assignee' | 'issuelinks'>> & {
  issuetype: { name: string; subtask?: boolean };
  summary: string;
  resolutiondate?: string | null;
  description?: Document | null;
  customfield_10010?: string;
  [releaseTeamFieldKey]?: { value: string }[];
  [releaseParticipantFieldKey]?: { accountId: string }[];
  [storyPointsField]?: number | null;
};

export type JiraIssueLink = IssueLink;
export type JiraIssue = Required<Pick<Issue, 'id' | 'key'>> & { fields: JiraIssueFields };
