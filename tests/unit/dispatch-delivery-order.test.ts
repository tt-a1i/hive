import { expect, onTestFinished, test } from 'vitest'
import { InboxWriteError } from '../../src/server/agent-inbox.js'
import type { LiveAgentRun } from '../../src/server/agent-runtime-types.js'
import { PtyInactiveError } from '../../src/server/http-errors.js'
import {
  createRuntimeStoreLifecycle,
  createRuntimeStoreServices,
} from '../../src/server/runtime-store-helpers.js'
import { createTeamOperations, type TeamOperationsInput } from '../../src/server/team-operations.js'
import { dispatchPorts } from '../helpers/dispatch-experiment/ports.js'
import { type DeliveryEvent, saveTrace } from '../helpers/dispatch-experiment/trace.js'

function gate() {
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  return { ready, release }
}

// Only this unit fixture controls the input sink. The ledger, message log,
// workspace counters, report/cancel paths and claim predicates are real.
function fixture() {
  const services = createRuntimeStoreServices()
  const lifecycle = createRuntimeStoreLifecycle({ services })
  onTestFinished(() => lifecycle.close())
  const { workspaceStore: ws, dispatchLedgerStore: ledger } = services
  const workspace = ws.createWorkspace('/tmp/hive-delivery-order', 'Order').id
  const worker = ws.addWorker(workspace, { name: 'Reader', role: 'coder' }).id
  const fromAgentId = `${workspace}:orchestrator`
  const run: LiveAgentRun = {
    agentId: worker,
    runId: 'unit',
    startedAt: Date.now(),
    status: 'running',
    output: '',
    exitCode: null,
    pid: null,
  }
  const starting = gate()
  let running = false
  const events: DeliveryEvent[] = []
  const inputs: string[] = []
  const writes: Array<{ begin: () => boolean; finish: (error?: Error) => Promise<void> }> = []
  let nextAttempt = 0
  let lastOwner: Pick<DeliveryEvent, 'attempt' | 'path'> | undefined
  const enter = (path: DeliveryEvent['path']) => {
    const real = dispatchPorts(services)
    let attempt = nextAttempt + 1
    const record = (id: string, kind: DeliveryEvent['kind']) =>
      events.push({ kind, path, id, attempt })
    const agentRuntime: TeamOperationsInput['agentRuntime'] = {
      ...real.agentRuntime,
      getActiveRunByAgentId: (_ws, id) => (running && id === worker ? run : undefined),
      peekAgentLaunchConfig: () => ({ command: 'fixture' }),
      startAgent: async () => {
        running = true
        await starting.ready
        return run
      },
      writeCancelPrompt: async () => {},
      writeSendPrompt: (_ws, _agent, id, _sender, _description, _text, _seq, options) => {
        let resolve!: (written: boolean) => void
        let reject!: (error: Error) => void
        const write = new Promise<boolean>((ok, fail) => {
          resolve = ok
          reject = fail
        })
        const ticket = attempt
        let authorized = false
        writes.push({
          begin() {
            authorized = options?.beforeWrite?.() ?? true
            events.push({ id, path, attempt: ticket, kind: authorized ? 'begin' : 'skip' })
            if (!authorized) resolve(false)
            return authorized
          },
          async finish(error) {
            if (!authorized) throw new Error('write must pass through beforeWrite')
            events.push({ id, path, attempt: ticket, kind: error ? 'fail' : 'write' })
            if (error) reject(error)
            else {
              inputs.push(id)
              resolve(true)
            }
            await write.catch(() => false)
          },
        })
        return { write, payloadBytes: 17 }
      },
    }
    return createTeamOperations({
      ...real,
      agentRuntime,
      claimQueuedDispatch(id) {
        attempt = ++nextAttempt
        const won = ledger.claimQueuedDispatch(id)
        if (won) lastOwner = { attempt, path }
        record(id, won ? 'claim' : 'miss')
        return won
      },
      reparkClaimedDispatch(id) {
        const changed = ledger.reparkClaimedDispatch(id)
        if (changed) record(id, 'requeue')
        return changed
      },
      markDispatchDelivered(input) {
        const before = ledger.getDispatch(workspace, input.dispatchId)?.deliveredAt
        ledger.markDelivered(input)
        if (
          before === null &&
          ledger.getDispatch(workspace, input.dispatchId)?.deliveredAt === input.deliveredAt
        )
          record(input.dispatchId, 'stamp')
      },
      markDispatchCancelled(input) {
        const result = ledger.markCancelled(input)
        if (result && lastOwner) events.push({ ...lastOwner, id: result.id, kind: 'cancel' })
        return result
      },
      markDispatchReportedByWorker(input) {
        const result = ledger.markReportedByWorker(input)
        if (result && lastOwner) events.push({ ...lastOwner, id: result.id, kind: 'report' })
        return result
      },
    })
  }
  const send = enter('send')
  const replay = (createdBeforeMs?: number) =>
    enter('replay').replayQueuedDispatches(
      workspace,
      worker,
      createdBeforeMs === undefined ? {} : { createdBeforeMs }
    )
  const pending = send.dispatchTask(workspace, worker, 'probe', { fromAgentId })
  const [dispatch] = ledger.listOpenWorkspaceDispatches(workspace)
  if (!dispatch) throw new Error('Expected a dispatch while waiting for launch')
  const id = dispatch.id
  const start = async () => {
    starting.release()
    expect((await pending).id).toBe(id)
  }
  return {
    id,
    events,
    writes,
    inputs,
    start,
    replay,
    write(index: number) {
      const entry = writes[index]
      if (!entry) throw new Error(`Missing scheduled write ${index}`)
      return entry
    },
    state() {
      const row = ledger.getDispatch(workspace, id)
      if (!row) throw new Error('Dispatch disappeared')
      return row
    },
    count: () => ws.getWorker(workspace, worker).pendingTaskCount,
    cancel: () => send.cancelTask(workspace, id, { fromAgentId, reason: 'stop' }),
    report: () => send.reportTask(workspace, worker, { dispatchId: id, text: 'done' }),
    check: (name: string) => {
      const result = saveTrace(name, 'controlled', events)
      expect(result.violations).toEqual([])
      return result
    },
  }
}

test.each(['send', 'replay'] as const)('only one input when %s claims first', async (first) => {
  const f = fixture()
  if (first === 'replay') f.replay()
  await f.start()
  f.replay()
  expect(f.events.filter((e) => e.kind === 'claim').map((e) => e.path)).toEqual([first])
  if (first === 'replay') expect(f.events.map((e) => e.kind)).toEqual(['claim', 'miss'])
  expect(f.writes).toHaveLength(1)
  expect(f.write(0).begin()).toBe(true)
  expect(f.state().deliveredAt).toBeNull()
  await f.write(0).finish()
  expect(f.state()).toMatchObject({ status: 'submitted', deliveredAt: expect.any(Number) })
  expect(f.inputs).toEqual([f.id])
  expect(f.count()).toBe(1)
  f.report()
  expect(f.count()).toBe(0)
  expect(f.state().status).toBe('reported')
  f.check(`${first}-wins`)
})

test('cancel before the final guard suppresses the write and the stamp', async () => {
  const f = fixture()
  await f.start()
  await f.cancel()
  expect(f.write(0).begin()).toBe(false)
  f.replay()
  expect(f.inputs).toEqual([])
  expect(f.state()).toMatchObject({ status: 'cancelled', deliveredAt: null })
  expect(f.count()).toBe(0)
  f.check('cancel-before-write')
})

test.each([
  'cancel',
  'report',
] as const)('in-flight input may finish after %s without reopening the row', async (close) => {
  const f = fixture()
  await f.start()
  expect(f.write(0).begin()).toBe(true)
  await f[close]()
  await f.write(0).finish()
  f.replay()
  expect(f.inputs).toEqual([f.id])
  expect(f.state()).toMatchObject({
    status: close === 'report' ? 'reported' : 'cancelled',
    deliveredAt: null,
  })
  expect(f.count()).toBe(0)
  f.check(`${close}-in-flight`)
})

test.each(['cancel', 'report'] as const)('late replay failure cannot undo %s', async (close) => {
  const f = fixture()
  f.replay()
  await f.start()
  expect(f.write(0).begin()).toBe(true)
  await f[close]()
  await f.write(0).finish(new PtyInactiveError('closed'))
  f.replay()
  expect(f.state().status).toBe(close === 'report' ? 'reported' : 'cancelled')
  expect(f.writes).toHaveLength(1)
  expect(f.count()).toBe(0)
  f.check(`${close}-late-failure`)
})

test.each([
  'send',
  'replay',
] as const)('%s pre-write failure permits one later successful delivery', async (path) => {
  const f = fixture()
  if (path === 'replay') f.replay()
  await f.start()
  expect(f.write(0).begin()).toBe(true)
  await f
    .write(0)
    .finish(path === 'replay' ? new PtyInactiveError('gone') : new InboxWriteError(null))
  expect(f.state()).toMatchObject({ status: 'queued', deliveredAt: null, submittedAt: null })
  expect(f.count()).toBe(1)
  f.replay()
  expect(f.write(1).begin()).toBe(true)
  await f.write(1).finish()
  expect(f.inputs).toEqual([f.id])
  expect(f.state().deliveredAt).toEqual(expect.any(Number))
  expect(f.events.filter((e) => e.kind === 'claim')).toHaveLength(2)
  f.check(`${path}-retry`)
})

// The clock comparison is injected through the actual startup API argument.
// Neither the database clock nor the PTY protocol is changed.
test.each([0, 1])('submitted scan with run.startedAt = createdAt + %i', async (delta) => {
  const f = fixture()
  await f.start()
  expect(f.write(0).begin()).toBe(true)
  const original = f.state()
  expect(original).toMatchObject({ status: 'submitted', deliveredAt: null })
  // Model a lost callback: never resolve the original write. The real crash
  // and the old process exit are tested separately in the POSIX experiment.
  f.events.push({ id: f.id, kind: 'crash', path: 'send', attempt: 1 })
  f.events.push({ id: f.id, kind: 'restart', path: 'replay', attempt: 2 })
  f.replay(original.createdAt + delta)
  if (delta === 0) {
    expect(f.writes).toHaveLength(1)
    expect(f.state()).toEqual(original)
    expect(f.count()).toBe(1)
  } else {
    expect(f.writes).toHaveLength(2)
    expect(f.write(1).begin()).toBe(true)
    await f.write(1).finish()
    expect(f.state().deliveredAt).toEqual(expect.any(Number))
  }
  const trace = f.check(delta === 0 ? 'equal-time' : 'later-start')
  expect(trace.unknown).toEqual([1])
  expect(trace.writes).toBe(delta)
})

test.runIf(process.env.HIVE_DELIVERY_EXPERIMENT === '1')(
  'replay the TLC overlap witness with independent ledger and input observations',
  async () => {
    const f = fixture()
    await f.start()
    expect(f.write(0).begin()).toBe(true)
    f.replay(f.state().createdAt + 1)
    expect(f.writes).toHaveLength(2)
    await f.write(0).finish()
    // Before the replay's sink has written anything, the old completion
    // already stamped the newly claimed row.
    expect(f.state().deliveredAt).toEqual(expect.any(Number))
    expect(f.write(1).begin()).toBe(true)
    await f.write(1).finish()
    expect(f.inputs).toEqual([f.id, f.id])
    expect(f.count()).toBe(1)
    const result = saveTrace('overlap-witness', 'controlled', f.events)
    expect(result.repeatedWrite).toBe(true)
    expect(result.violations).toContain('invalid-requeue')
    expect(result.violations).toContain('invalid-stamp')
  }
)
