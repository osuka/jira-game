export const jiraPort = Number(process.env.JIRA_PORT ?? 4317);
export const jiraUser = process.env.JIRA_USER ?? 'standup@example.cat';
export const jiraToken = process.env.JIRA_TOKEN ?? 'local-demo-token';
export const jiraAuthorization = 'Basic ' + Buffer.from(jiraUser + ':' + jiraToken).toString('base64');
