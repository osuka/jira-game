import { createServer } from 'vite';
import { startJira } from './jira-api';

const api = await startJira();
try {
  const app = await createServer();
  await app.listen();
  app.printUrls();
} catch (error) {
  api.stop();
  throw error;
}
