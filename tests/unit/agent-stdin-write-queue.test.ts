import { afterEach, describe, expect, test, vi } from 'vitest'
import { createAgentStdinDispatcher } from '../../src/server/agent-stdin-dispatcher.js'
import { PtyInactiveError } from '../../src/server/http-errors.js'
import { expandInboxReferences } from '../helpers/inbox.js'

type FakeRun = {
  agentId: string
  runId: string
  startedAt: number
  status: string
  output: string
}

const BRACKET_OPEN = '[200~'

const makeHarness = (command: string, input: { failWrite?: boolean } = {}) => {
  const runs: FakeRun[] = []
  const writes: Array<{ runId: string; text: string }> = []
  const agentManager = {
    getRun: (runId: string) => {
      const run = runs.find((item) => item.runId === runId)
      if (!run) throw new Error(`no run ${runId}`)
      return run
    },
    writeInput: (runId: string, text: string) => {
      if (input.failWrite) throw new Error('pty write failed')
      writes.push({ runId, text })
      const run = runs.find((item) => item.runId === runId)
      if (!run) return
      if (text.includes(BRACKET_OPEN)) {
        run.output += '\n[Pasted Content 42 chars]\n'
      } else if (text === '\r') {
        run.output += '\nsubmitted\n❯ '
      }
    },
  }
  const registry = { list: () => runs.map((run) => ({ ...run })) }
  const dispatcher = createAgentStdinDispatcher({
    agentManager: agentManager as never,
    getLaunchConfig: () => ({ command, args: [] }),
    getWorkspaceId: (agentId: string) => agentId.split(':')[0] ?? '',
    registry: registry as never,
    syncRun: (run) => run,
  })
  return { runs, writes, dispatcher }
}

describe('per-agent stdin write queue', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test.each([
    'please draft the migration',
    'line one\nline two & <literal>',
  ])('delivers the user text verbatim to the orchestrator and submits it once (%j)', async (text) => {
    const { dispatcher, runs, writes } = makeHarness(process.execPath)
    runs.push({
      agentId: 'ws:orchestrator',
      runId: 'r1',
      startedAt: 1,
      status: 'running',
      output: '',
    })
    await dispatcher.deliverUserInputToOrchestrator('ws', text, { requireActiveRun: true })
    expect(writes).toEqual([{ runId: 'r1', text: `${text}\r` }])
  })

  test('uncontended write to an agent with no active run throws synchronously (send contract)', () => {
    const { dispatcher } = makeHarness(process.execPath) // no runs registered
    expect(() => dispatcher.writeSendPrompt('ws', 'ws:w1', 'd1', 'Orchestrator', 'do it')).toThrow(
      PtyInactiveError
    )
  })

  test('two writes to the same agent do not interleave: the first submit precedes the second paste', async () => {
    vi.useFakeTimers()
    const { runs, writes, dispatcher } = makeHarness('codex')
    runs.push({
      agentId: 'ws:orchestrator',
      runId: 'r1',
      startedAt: 1,
      status: 'running',
      output: 'ready\n❯ ',
    })

    const first = dispatcher.deliverUserInputToOrchestrator('ws', 'PAYLOAD_FIRST')
    const second = dispatcher.deliverUserInputToOrchestrator('ws', 'PAYLOAD_SECOND')

    // Let both the paste→submit setTimeouts and the queue-draining microtasks run.
    await vi.runAllTimersAsync()
    await Promise.all([first, second])

    const texts = writes.map((w) => expandInboxReferences(w.text))
    const firstPaste = texts.findIndex(
      (t) => t.includes(BRACKET_OPEN) && t.includes('PAYLOAD_FIRST')
    )
    const secondPaste = texts.findIndex(
      (t) => t.includes(BRACKET_OPEN) && t.includes('PAYLOAD_SECOND')
    )
    expect(firstPaste).toBeGreaterThanOrEqual(0)
    expect(secondPaste).toBeGreaterThanOrEqual(0)
    // A submit Enter ('\r') must appear BETWEEN the two pastes — proving the
    // first write's full sequence finished before the second began. Without the
    // queue, the second paste lands immediately after the first (no '\r'
    // between), so this fails.
    const submitBetween = texts.slice(firstPaste + 1, secondPaste).some((t) => t === '\r')
    expect(submitBetween).toBe(true)
  })

  test('the dispatch guard receives the actual target when a queued write changes runs', async () => {
    vi.useFakeTimers()
    const { runs, writes, dispatcher } = makeHarness('codex')
    const run = {
      agentId: 'ws:w2',
      runId: 'old',
      startedAt: 1,
      status: 'running',
      output: 'ready\n❯ ',
    }
    runs.push(run)
    const first = dispatcher.writeCancelPrompt('ws', 'ws:w2', 'previous', 'done')
    const next = dispatcher.writeSendPrompt('ws', 'ws:w2', 'd2', 'Orchestrator', 'follow-up', 0, {
      beforeWrite: (target) => target?.runId === 'replacement',
    })
    runs.push({ ...run, runId: 'replacement', startedAt: 2 })
    await vi.advanceTimersByTimeAsync(3000)
    await first
    expect(await next.write).toBe(true)
    const delivered = writes.filter((w) => expandInboxReferences(w.text).includes('follow-up'))
    expect(delivered.map((w) => w.runId)).toEqual(['replacement'])
  })

  test('writes to different agents are not blocked by each other', async () => {
    vi.useFakeTimers()
    const { runs, writes, dispatcher } = makeHarness('codex')
    runs.push({
      agentId: 'ws:orchestrator',
      runId: 'r1',
      startedAt: 1,
      status: 'running',
      output: 'ready\n❯ ',
    })
    runs.push({
      agentId: 'ws:w2',
      runId: 'r2',
      startedAt: 1,
      status: 'running',
      output: 'ready\n❯ ',
    })

    const user = dispatcher.deliverUserInputToOrchestrator('ws', 'ORCH_MSG')
    const cancel = dispatcher.writeCancelPrompt('ws', 'ws:w2', 'd9', 'stop now')

    // Before any submit timer fires, both agents should already have pasted —
    // neither waits on the other's chain.
    await Promise.resolve()
    expect(writes.some((w) => w.runId === 'r1')).toBe(true)
    expect(writes.some((w) => w.runId === 'r2')).toBe(true)
    await vi.runAllTimersAsync()
    await Promise.all([user, cancel])
  })
})
