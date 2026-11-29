export interface FilterSelection {
  teamIds: string[];
  memberIds: string[];
}

export const allReleases: FilterSelection = { teamIds: [], memberIds: [] };

export function jqlValues(values: string[]) {
  return values.map(value => JSON.stringify(value)).join(', ');
}

export const releaseTeamField = 10018;
export const releaseParticipantField = 10017;

// Release filter fields represent ownership and assignment on descendant tasks.
export function releaseJql({ teamIds, memberIds }: FilterSelection) {
  return [
    'issuetype = REL',
    teamIds.length && 'cf[' + releaseTeamField + '] in (' + jqlValues(teamIds) + ')',
    memberIds.length && 'cf[' + releaseParticipantField + '] in (' + jqlValues(memberIds) + ')',
  ].filter(Boolean).join(' AND ');
}

export function parseReleaseJql(jql: string): FilterSelection | null {
  const match = /^issuetype = REL(?: AND cf\[10018\] in \((.*?)\))?(?: AND cf\[10017\] in \((.*?)\))?$/.exec(jql);
  if (!match) return null;
  try {
    const parse = (values?: string): string[] => {
      const items: unknown[] = JSON.parse('[' + (values ?? '') + ']');
      if (!items.every(item => typeof item === 'string')) throw new Error('Expected string IDs');
      return [...new Set(items)];
    };
    const selection = { teamIds: parse(match[1]), memberIds: parse(match[2]) };
    return releaseJql(selection) === jql ? selection : null;
  } catch {
    return null;
  }
}
