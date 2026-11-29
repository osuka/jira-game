import { Fragment, useEffect, useState } from 'react';
import { fetchIssue, readStoryPoints, textOf } from './jira-client';
import { formatStoryPoints } from './model';
import type { Issue } from 'jira.js/cloud/models';
import board from '../config/board.json';
import { ThemeSelect } from './theme';

export function JiraLink({ issue }: { issue: string }) {
  return <a className="jira-link" href={'/browse/' + encodeURIComponent(issue)}
    target="_blank" rel="noopener" title={'Open ' + issue + ' in simulated Jira (new tab)'}>{issue}</a>;
}

export function JiraIssuePage({ issueKey }: { issueKey: string }) {
  const [issue, setIssue] = useState<Issue | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    document.title = issueKey + ' · Simulated Jira';
    async function load() {
      try {
        const data = await fetchIssue(issueKey);
        if (!data.fields) throw new Error('Jira returned an issue without fields.');
        if (active) setIssue(data);
      } catch (error) {
        if (active) setError(error instanceof Error ? error.message : String(error));
      }
    }
    void load();
    return () => { active = false; };
  }, [issueKey]);

  const points = issue ? readStoryPoints(issue) : undefined;
  const estimate = points === undefined ? undefined : formatStoryPoints(points);

  return <>
    <header className="topbar">
      <h1>Simulated Jira</h1>
      <div className="sync">
        <ThemeSelect />
        <a className="jira-link" href="/">{board.title}</a>
      </div>
    </header>
    <main className="jira-issue-page">
      {error ? <p role="alert">{error}</p> : issue?.fields ? <article className="lane">
        <p className="eyebrow">{issue.key} · {issue.fields.issuetype?.name}</p>
        <h2>{issue.fields.summary}</h2>
        <dl>
          {issue.fields.duedate && <><dt>Target date</dt><dd><time dateTime={issue.fields.duedate}>{issue.fields.duedate}</time></dd></>}
          {issue.fields.status && <><dt>Status</dt><dd>{issue.fields.status.name}</dd></>}
          {(issue.fields.issuetype?.name === 'Story' || issue.fields.issuetype?.subtask || issue.fields.assignee) && <>
            <dt>Assignee</dt><dd>{issue.fields.assignee?.displayName ?? issue.fields.assignee?.accountId ?? 'Unassigned'}</dd>
          </>}
          {estimate !== undefined && <><dt>Story points</dt>
            <dd>{estimate === '∞' ? '∞ · Cannot be done as-is' : estimate}</dd></>}
          {issue.fields.issuelinks?.map(link => {
            const linkedIssue = link.inwardIssue ?? link.outwardIssue;
            return linkedIssue?.key && <Fragment key={link.id}>
              <dt>{link.inwardIssue ? link.type?.inward : link.type?.outward}</dt>
              <dd><JiraLink issue={linkedIssue.key} /> {linkedIssue.fields?.summary}</dd>
            </Fragment>;
          })}
          {issue.fields.parent?.key && <><dt>Parent</dt><dd><JiraLink issue={issue.fields.parent.key} /></dd></>}
        </dl>
        <p className="jira-issue-description">{textOf(issue.fields.description)}</p>
      </article> : <p role="status">Loading {issueKey}…</p>}
    </main>
  </>;
}
