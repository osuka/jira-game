import { defineConfig } from 'vite';
import { jiraAuthorization, jiraPort } from './server/settings';

const proxy = {
  '/jira/rest/': {
    target: 'http://127.0.0.1:' + jiraPort,
    rewrite: (path: string) => path.slice('/jira'.length),
    headers: { Authorization: jiraAuthorization },
  },
};

export default defineConfig({
  server: {
    host: '127.0.0.1',
    proxy,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/server/**', '**/.jira-local/**', '**/vite.config.ts'] },
  },
  preview: { host: '127.0.0.1', proxy },
});
