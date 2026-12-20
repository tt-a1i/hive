import type { WorkspaceSummary } from '../shared/types.js'
import type { PersistedAgentRun } from './agent-run-store.js'
import type { LiveAgentRun } from './agent-runtime-types.js'
import type { AgentStdinDispatcher } from './agent-stdin-dispatcher.js'
import type { AgentTokenRegistry } from './agent-tokens.js'
import type { PtyOutputBus } from './pty-output-bus.js'

interface StartAgentOptions {
  hivePort: string
}

export interface AgentRuntime extends AgentStdinDispatcher {
  isAgentSwitching: (workspaceId: string, agentId: string) => boolean
  switchAgentLaunch: (
    workspace: WorkspaceSummary,
    agentId: string,
    configure: () => void,
    input: { hivePort: string; restart: boolean }
  ) => Promise<LiveAgentRun | null>
  close: () => Promise<void>
  configureAgentLaunch: (
    workspaceId: string,
    agentId: string,
    input: import('./agent-run-store.js').AgentLaunchConfigInput
  ) => void
  discardAgentRuns: (agentId: string) => void
  invalidateAgentLaunchConfig: (workspaceId: string, agentId: string) => void
  deleteAgentLaunchConfig: (workspaceId: string, agentId: string) => void
  getActiveRunByAgentId: (workspaceId: string, agentId: string) => LiveAgentRun | undefined
  peekAgentLaunchConfig: (
    workspaceId: string,
    agentId: string
  ) => import('./agent-run-store.js').AgentLaunchConfigInput | undefined
  findLiveRun: (runId: string) => LiveAgentRun | undefined
  getLiveRun: (runId: string) => LiveAgentRun
  waitForRunExit: (runId: string, timeoutMs: number) => Promise<boolean>
  getPtyOutputBus: () => PtyOutputBus
  listAgentRuns: (agentId: string) => PersistedAgentRun[]
  pauseRun: (runId: string) => void
  peekAgentToken: (agentId: string) => string | undefined
  resizeAgentRun: (runId: string, cols: number, rows: number) => void
  resumeRun: (runId: string) => void
  startAgent: (
    workspace: WorkspaceSummary,
    agentId: string,
    input: StartAgentOptions
  ) => Promise<LiveAgentRun>
  stopAgentRun: (runId: string) => void
  validateAgentToken: AgentTokenRegistry['validate']
}

export type { StartAgentOptions }
