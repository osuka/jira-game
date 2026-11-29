import { addMonths, dateKey, daysApart, todayDate } from './calendar';
import { JiraLink } from './jira-issue';
import type { Epic, Release } from './model';

type Milestone = { id: string; title: string; kind: 'Release' | 'Epic'; parent?: string };

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const rangeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function until(days: number) {
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  const weeks = Math.floor(days / 7);
  const remaining = days % 7;
  const parts = [];
  if (weeks) parts.push(weeks + (weeks === 1 ? ' week' : ' weeks'));
  if (remaining) parts.push(remaining + (remaining === 1 ? ' day' : ' days'));
  return 'In ' + parts.join(', ');
}

export function Roadmap({ releases, showEpic }: { releases: Release[]; showEpic: (epic: Epic) => boolean }) {
  const today = todayDate();
  const end = addMonths(today, 3);
  const firstDate = dateKey(today);
  const lastDate = dateKey(end);
  const byDate = new Map<string, Milestone[]>();

  function add(date: string | null | undefined, milestone: Milestone) {
    if (!date || date < firstDate || date > lastDate) return;
    const milestones = byDate.get(date);
    if (milestones) milestones.push(milestone);
    else byDate.set(date, [milestone]);
  }

  for (const release of releases) {
    add(release.dueDate, { id: release.id, title: release.name, kind: 'Release' });
    if (release.status === 'done') continue;
    for (const epic of release.epics.filter(showEpic)) {
      add(epic.dueDate, { id: epic.id, title: epic.title, kind: 'Epic', parent: release.id });
    }
  }

  const dates = [...byDate].sort(([a], [b]) => a.localeCompare(b));

  return <section className="roadmap" aria-labelledby="roadmap-title">
    <div className="section-heading">
      <h2 id="roadmap-title">Roadmap</h2>
      <p>{rangeFormat.formatRange(today, end)}</p>
    </div>
    {dates.length > 0 ? <ol className="roadmap-dates">
      {dates.map(([key, milestones]) => {
        const date = new Date(key + 'T00:00:00Z');
        return <li className="roadmap-date" key={key}>
          <div className="roadmap-date-heading">
            <time dateTime={key}>{dateFormat.format(date)}</time>
            <span>{until(daysApart(today, date))}</span>
          </div>
          <ul>
            {milestones.map(item => <li key={item.id} className="roadmap-milestone" data-kind={item.kind}>
              <div><JiraLink issue={item.id} /> <span>{item.kind}{item.parent && ' · ' + item.parent}</span></div>
              <strong>{item.title}</strong>
            </li>)}
          </ul>
        </li>;
      })}
    </ol> : <p className="roadmap-empty">No matching releases or epics are scheduled for the next three months.</p>}
  </section>;
}
