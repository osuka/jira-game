# JIRA Releases Progress Tracker

An experiment in finding the “perfect flow” for tracking releases, epics, and stories across complex team setups. A local Jira-shaped API serves a simulated backlog for exploring dates, blockers, and handoffs. Keep the board compact and legible at meeting speed.

## Product design

- The hierarchy is release (REL) → epic → story → subtask. Team ownership and individual assignment are separate. Define members once in `config/roster.json` and reference their IDs from teams and assignments. A member can belong to multiple teams.
- The roadmap groups releases and dated epics by target date over the next three months. The release map shows filtered story counts, blockers, and progress. Its participant list covers the full release. Clicking a release opens its details below the map. Done releases start as title-only cards and are hidden once their resolution date is more than three months old. Use the due date when the resolution date is missing.
- Global team and member selections update the saved Jira filter for REL issues. Match any selected team and any selected member, with both groups applying to the same story or its subtasks. A matching subtask keeps its parent visible for context. Apply the same selections to the roadmap and release details.
- In Epics, change status with the dropdown and reorder stories within an epic by dragging. In Workflow, dropping a story into another lane changes its status. Empty lanes remain drop targets. Blocked is a workflow status. Dependency links are independent of status. Done and Won’t do count as closed.
- Subtasks stay inside their parent and have independent statuses, assignments, and story points. The assignee picker starts with the owning team and offers Others and Unassigned. Show estimates above 8 as ∞ and send 13 to Jira for that choice.
- In Epics, Collapse All returns descriptions to three-line previews and closes subtask lists. Keep epic columns and story cards visible.
- Use expandable three-line descriptions and links to simulated Jira issue pages where issue details are needed.

## Architecture and change rules

- Use Bun, strict TypeScript, React, and Vite. Use `bun.lock` for dependencies. Reuse the domain types in `src/model.ts` and the workflow definitions in `src/workflow.ts`.
- Load board copy and the Jira filter ID from `config/board.json` and the roster from `config/roster.json`. Keep Jira calls and issue mapping in `src/jira-client.ts`. Use jira.js, documented Jira Cloud or Jira Software endpoints, and the SDK types where they fit. Update simulator responses and mapping together when adding fields or operations. The Vite proxy supplies credentials server-side.
- Fetch the saved filter and search for REL issues, then query epics, stories, and subtasks by parent key. Keep **Initial Jira requests** tied to actual SDK requests, including paginated searches. Keep the initial log available after refresh.
- `server/jira-api.ts` owns Jira state. Preserve authentication, simulated latency, and serialized atomic JSON writes. Save successful mutations and their request details together, expose history through the Jira audit endpoint, and refresh the board after successful writes. Keep the last good snapshot and the theme preference in browser storage.
- Add representative examples to `server/seed-data.json` for new data-driven features. Backfill missing fields in existing state when needed while preserving saved edits. Use a temporary `JIRA_STATE_FILE` for tests.

## Verify changes

Run `bun run typecheck` and `bun run build`. Use `bun run dev` to start both the board and simulator. Exercise the affected flow through the normal UI. For persistence changes, check the result after a refresh or server restart. Update `README.md` when setup, configuration, or user-facing controls change.
