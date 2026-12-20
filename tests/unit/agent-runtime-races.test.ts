import '../helpers/mock-node-pty.ts'

import { describe, expect, test, vi } from 'vitest'

import { createAgentRuntime } from '../../src/server/agent-runtime.js'
import { PtyInactiveError } from '../../src/server/http-errors.js'
import { expandInboxReferences } from '../helpers/inbox.js'

const outputBus = {
  clear: () => {},
  publish: () => {},
  subscribe: () => () => {},
}

const sessionStore = {
  clearLastSessionId: () => {},
  getLastSessionId: () => undefined,
  setLastSessionId: () => {},
}

describe('agent runtime races (unit)', () => {
  test('onExit that fires immediately still leaves persisted run not stuck in running', async () => {
    const updates: Array<{ runId: string; status: string; exitCode: number | null }> = []

    const runtime = createAgentRuntime(
      {
        getRun: () => ({
          agentId: 'agent-1',
          exitCode: 0,
          output: '',
          pid: 1,
          runId: 'run-1',
          status: 'exited',
        }),
        startAgent: async (input) => {
          input.onExit?.({ exitCode: 0, runId: 'run-1' })
          return {
            agentId: 'agent-1',
            exitCode: null,
            output: '',
            pid: 1,
            runId: 'run-1',
            status: 'starting',
          }
        },
        getOutputBus: () => outputBus,
        pauseRun: () => {},
        removeRun: () => {},
        resizeRun: () => {},
        resumeRun: () => {},
        stopRun: () => {},
        writeInput: () => {},
      },
      {
        insertAgentRun: () => {},
        listAgentRuns: () => [],
        listLaunchConfigs: () => [
          {
            workspaceId: 'ws-1',
            agentId: 'agent-1',
            config: { command: process.execPath, args: [] },
          },
        ],
        deleteLaunchConfig: () => {},
        markUnfinishedRunsStale: () => {},
        saveLaunchConfig: () => {},
        updatePersistedRun: (runId, status, exitCode) => {
          updates.push({ runId, status, exitCode })
        },
      },
      sessionStore,
      () => undefined,
      () => {}
    )

    await runtime.startAgent({ id: 'ws-1', name: 'A', path: '/tmp/a' }, 'agent-1', {
      hivePort: '4010',
    })

    expect(updates).toContainEqual({ runId: 'run-1', status: 'exited', exitCode: 0 })
  })

  test('stopAgentRun is idempotent for an already stopped run', () => {
    const stopSpy = vi.fn()
    const runtime = createAgentRuntime(
      {
        getRun: () => ({
          agentId: 'agent-1',
          exitCode: 0,
          output: '',
          pid: 1,
          runId: 'run-1',
          status: 'exited',
        }),
        startAgent: async () => ({
          agentId: 'agent-1',
          exitCode: 0,
          output: '',
          pid: 1,
          runId: 'run-1',
          status: 'exited',
        }),
        getOutputBus: () => outputBus,
        pauseRun: () => {},
        removeRun: () => {},
        resizeRun: () => {},
        resumeRun: () => {},
        stopRun: stopSpy,
        writeInput: () => {},
      },
      {
        insertAgentRun: () => {},
        listAgentRuns: () => [],
        listLaunchConfigs: () => [],
        deleteLaunchConfig: () => {},
        markUnfinishedRunsStale: () => {},
        saveLaunchConfig: () => {},
        updatePersistedRun: () => {},
      },
      sessionStore,
      () => undefined,
      () => {}
    )

    runtime.stopAgentRun('run-1')
    runtime.stopAgentRun('run-1')
    expect(stopSpy).not.toHaveBeenCalled()
  })

  test('failed stdin write exposes the transport failure and keeps the complete dispatch in the inbox', async () => {
    const writes: (string | Buffer)[] = []

    const runtime = createAgentRuntime(
      {
        getRun: () => ({
          agentId: 'agent-1',
          exitCode: null,
          output: 'ready',
          pid: 1,
          runId: 'run-1',
          status: 'running',
        }),
        startAgent: async () => ({
          agentId: 'agent-1',
          exitCode: null,
          output: '',
          pid: 1,
          runId: 'run-1',
          status: 'starting',
        }),
        getOutputBus: () => outputBus,
        pauseRun: () => {},
        removeRun: () => {},
        resizeRun: () => {},
        resumeRun: () => {},
        stopRun: () => {},
        writeInput: (_runId, text) => {
          writes.push(text)
          throw new Error('EPIPE')
        },
      },
      {
        insertAgentRun: () => {},
        listAgentRuns: () => [],
        listLaunchConfigs: () => [
          {
            workspaceId: 'ws-1',
            agentId: 'agent-1',
            config: { command: process.execPath, args: [] },
          },
        ],
        deleteLaunchConfig: () => {},
        markUnfinishedRunsStale: () => {},
        saveLaunchConfig: () => {},
        updatePersistedRun: () => {},
      },
      sessionStore,
      () => undefined,
      () => {}
    )

    await runtime.startAgent({ id: 'ws-1', name: 'A', path: '/tmp/a' }, 'agent-1', {
      hivePort: '4010',
    })

    expect(() =>
      runtime.writeSendPrompt(
        'ws-1',
        'agent-1',
        'dispatch-1',
        'Orchestrator',
        'Implement login\nPreserve full context in inbox when EPIPE occurs.'
      )
    ).toThrow(PtyInactiveError)

    expect(writes).toHaveLength(1)
    const wakeup = String(writes[0])
    expect(wakeup).toContain('dispatch_id=dispatch-1')
    const payload = expandInboxReferences(wakeup)
    expect(payload).toContain('Implement login')
    expect(payload).toContain('@Orchestrator')
  })

  test('does not retain live run when persisted insert fails', async () => {
    const runtime = createAgentRuntime(
      {
        getRun: () => ({
          agentId: 'agent-1',
          exitCode: null,
          output: '',
          pid: 1,
          runId: 'run-1',
          status: 'running',
        }),
        startAgent: async () => ({
          agentId: 'agent-1',
          exitCode: null,
          output: '',
          pid: 1,
          runId: 'run-1',
          status: 'starting',
        }),
        getOutputBus: () => outputBus,
        pauseRun: () => {},
        removeRun: () => {},
        resizeRun: () => {},
        resumeRun: () => {},
        stopRun: () => {},
        writeInput: () => {},
      },
      {
        insertAgentRun: () => {
          throw new Error('sqlite insert failed')
        },
        listAgentRuns: () => [],
        listLaunchConfigs: () => [
          {
            workspaceId: 'ws-1',
            agentId: 'agent-1',
            config: { command: process.execPath, args: [] },
          },
        ],
        deleteLaunchConfig: () => {},
        markUnfinishedRunsStale: () => {},
        saveLaunchConfig: () => {},
        updatePersistedRun: () => {},
      },
      sessionStore,
      () => undefined,
      () => {}
    )

    await expect(
      runtime.startAgent({ id: 'ws-1', name: 'A', path: '/tmp/a' }, 'agent-1', {
        hivePort: '4010',
      })
    ).rejects.toThrow(/sqlite insert failed/)

    expect(() => runtime.getLiveRun('run-1')).toThrow(/Live run not found/)
  })
})
