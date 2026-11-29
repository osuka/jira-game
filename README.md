# JIRA Releases Progress Tracker

An experiment in finding the “perfect flow” for tracking releases, epics, and stories across a complex team setup. The prototype explores how teams can share a release view, spot blockers and dependencies, and coordinate handoffs while keeping individual assignments and team ownership visible.

The project includes simulated data served by a local Jira-shaped API. The board uses the same kinds of requests it would make to Jira, including saved-filter searches, issue transitions, assignments, and ranking.

## Run locally

```sh
bun install --frozen-lockfile
bun run dev
```

Open the Vite URL printed in your terminal. The command starts both the board and the simulator. Run `bun run typecheck` to check TypeScript and `bun run build` to build the board into `dist/`.

## Architecture

```mermaid
flowchart TD
    Config["Local board and roster configuration"] --> Board["React progress tracker"]
    Board <--> Cache["Browser snapshot"]
    Board --> Client["jira.js adapter"]
    Client --> Proxy["Vite proxy with server-side credentials"]
    Proxy --> Jira["Local Jira-shaped API"]
    Seed["Simulated backlog"] --> Jira
    Jira <--> State["JSON state, saved filter and audit history"]
```

## Explore the workflow

- Use the roadmap and release map to review upcoming dates, open work, and blockers. Select teams or members to narrow the saved release filter. Hold Command, Control, or Alt/Option to add selections within a group.
- Click a release to open its details. In **Epics**, update statuses and reorder stories. In **Workflow**, drag a story between status lanes. Both views support assignment and estimates for stories and subtasks.
- Follow dependency links across releases. Change **Blocked** through the workflow status controls.
- Expand **Initial Jira requests** to inspect how the board loads the saved filter, releases, epics, stories, and subtasks. **Latest refresh requests** shows the most recent reload, and **Simulated Jira activity** shows recorded changes.

## Configure your setup

- [config/roster.json](config/roster.json) defines teams and their members. A member can belong to multiple teams.
- [config/board.json](config/board.json) sets the board copy and saved Jira filter ID.
- [server/seed-data.json](server/seed-data.json) defines the simulated backlog. Use roster IDs for team ownership and assignments.

The simulator listens on `127.0.0.1:4317` by default. Set `JIRA_PORT`, `JIRA_USER`, and `JIRA_TOKEN` to change the local connection settings. Vite supplies the credentials on the server side.

On first run, the simulator seeds `.jira-local/state.json`. Changes to issues and the saved filter, along with their audit history, survive restarts. Set `JIRA_STATE_FILE` to use a separate state file for an experiment.
