import type { TeamListItem, WorkspaceSummary } from '../../../src/shared/types.js'

export const DEMO_WORKSPACE: WorkspaceSummary = {
  id: 'demo-workspace',
  name: 'demo-todo-app',
  path: '/Users/you/demo-todo-app',
}

export const DEMO_WORKERS: TeamListItem[] = [
  {
    id: 'demo-coder',
    name: 'ada-lovelace',
    role: 'coder',
    status: 'working',
    pendingTaskCount: 1,
    lastPtyLine: 'Editing src/routes/todos.ts (line 42)',
    commandPresetId: 'claude',
  },
  {
    id: 'demo-reviewer',
    name: 'socrates',
    role: 'reviewer',
    status: 'idle',
    pendingTaskCount: 0,
    commandPresetId: 'gemini',
  },
]

export const DEMO_TASKS_MD = `# Todo app

- [x] Set up Express server
- [x] Add /todos GET endpoint
- [ ] Add /todos POST endpoint
- [ ] Write Vitest for both endpoints
- [ ] Wire up SQLite for persistence
`
