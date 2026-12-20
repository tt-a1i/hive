import { expect, onTestFinished, test, vi } from 'vitest'
import { InboxWriteError } from '../../src/server/agent-inbox.js'
import type { LiveAgentRun } from '../../src/server/agent-runtime-types.js'
import { PtyInactiveError } from '../../src/server/http-errors.js'
import {
  createRuntimeStoreLifecycle,
  createRuntimeStoreServices,
} from '../../src/server/runtime-store-helpers.js'

// Only the input and run boundaries are controlled. Use the real team
// operations, SQLite claim, recovery, pending count and delivery stamp.
async function fixture(first: 'send' | 'replay' = 'replay', ready?: Promise<void>) {
  const services = createRuntimeStoreServices()
  const { agentRuntime, workspaceStore, teamOps, dispatchLedgerStore } = services
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await createRuntimeStoreLifecycle({ services }).close()
  })
  const ws = workspaceStore.createWorkspace('/tmp/hive-dispatch-live', 'Replay').id
  const worker = workspaceStore.addWorker(ws, { name: 'Reader', role: 'coder' }).id
  const runs = (runId: string, startedAt: number): LiveAgentRun => ({
    agentId: worker,
    runId,
    status: 'running',
    startedAt,
    pid: null,
    output: '',
    exitCode: null,
  })
  let active: LiveAgentRun | undefined
  vi.spyOn(agentRuntime, 'getActiveRunByAgentId').mockImplementation(() => active)
  vi.spyOn(agentRuntime, 'peekAgentLaunchConfig').mockReturnValue({ command: 'fixture', args: [] })
  vi.spyOn(agentRuntime, 'startAgent').mockImplementation(async () => {
    const [dispatch] = dispatchLedgerStore.listOpenWorkspaceDispatches(ws)
    if (!dispatch) throw new Error('Expected queued task before launch')
    active = runs('first', dispatch.createdAt + 1)
    if (ready) active.postStartInputReady = ready
    return active
  })
  const inputs: string[] = []
  const writes: Array<{
    begin: () => boolean
    finish: (failure?: Error) => Promise<void>
  }> = []
  vi.spyOn(agentRuntime, 'writeSendPrompt').mockImplementation(
    (_ws, _worker, id, _sender, _description, _text, _seen, options) => {
      let resolve!: (written: boolean) => void
      let reject!: (failure: Error) => void
      const promise = new Promise<boolean>((ok, fail) => {
        resolve = ok
        reject = fail
      })
      let allowed = false
      writes.push({
        begin() {
          if (!active) throw new Error('Expected an active input target')
          allowed = options?.beforeWrite?.(active) ?? true
          if (!allowed) resolve(false)
          return allowed
        },
        async finish(failure) {
          if (!allowed) throw new Error('Expected input to pass the write guard')
          if (failure) reject(failure)
          else {
            inputs.push(id)
            resolve(true)
          }
          await promise.catch(() => false)
        },
      })
      return { write: promise, payloadBytes: 23 }
    }
  )
  const dispatch = await teamOps.dispatchTask(ws, worker, 'task', {
    fromAgentId: `${ws}:orchestrator`,
    autoStartWorker: first === 'send',
  })
  const replay = () => {
    if (!active) throw new Error('Expected a run for startup recovery')
    teamOps.replayQueuedDispatches(ws, worker, { createdBeforeMs: active.startedAt })
  }
  const start = (runId: string, scan = true) => {
    // A replacement may have the same clock reading as its predecessor.
    active = runs(runId, dispatch.createdAt + 1)
    if (scan) replay()
  }
  if (first === 'replay') start('first')
  return {
    db: services.db,
    id: dispatch.id,
    inputs,
    writes,
    replay,
    start,
    row: () => dispatchLedgerStore.getDispatch(ws, dispatch.id),
    pending: () => workspaceStore.getWorker(ws, worker).pendingTaskCount,
    write(index: number) {
      const value = writes[index]
      if (!value) throw new Error(`No write ${index}`)
      return value
    },
  }
}

test.each([
  'send',
  'replay',
] as const)('a startup scan cannot reclaim an active %s before or during input', async (path) => {
  const f = await fixture(path)
  expect(f.row()).toMatchObject({ status: 'submitted', deliveredAt: null })
  f.replay()
  expect(f.writes).toHaveLength(1)
  expect(f.write(0).begin()).toBe(true)
  f.replay()
  expect(f.writes).toHaveLength(1)
  await f.write(0).finish()
  f.replay()
  expect(f.writes).toHaveLength(1)
  expect(f.inputs).toEqual([f.id])
  expect(f.pending()).toBe(1)
  expect(f.row()).toMatchObject({ status: 'submitted', deliveredAt: expect.any(Number) })
})

test('input still queued at run replacement belongs to the run that actually begins it', async () => {
  const f = await fixture()
  // The serial stdin queue resolves the active run again at dequeue. That
  // can happen before the replacement's post-start backlog callback.
  f.start('second', false)
  expect(f.write(0).begin()).toBe(true)
  f.replay()
  expect(f.writes).toHaveLength(1)
  await f.write(0).finish()
  expect(f.inputs).toEqual([f.id])
  expect(f.row()?.deliveredAt).toEqual(expect.any(Number))
})

test('only the replacement run can begin a write after reclaiming the row', async () => {
  const f = await fixture()
  f.start('second')
  expect(f.write(0).begin()).toBe(false)
  expect(f.write(1).begin()).toBe(true)
  await f.write(1).finish()
  expect(f.inputs).toEqual([f.id])
  expect(f.row()?.deliveredAt).toEqual(expect.any(Number))
})

test.each([
  'success',
  'failure',
])('late %s cannot confirm or undo a newer claim', async (outcome) => {
  const f = await fixture()
  expect(f.write(0).begin()).toBe(true)
  f.start('second')
  await f.write(0).finish(outcome === 'failure' ? new PtyInactiveError('stopped') : undefined)
  expect(f.row()).toMatchObject({ status: 'submitted', deliveredAt: null })
  f.replay()
  expect(f.writes).toHaveLength(2)
  expect(f.write(1).begin()).toBe(true)
  await f.write(1).finish()
  expect(f.row()?.deliveredAt).toEqual(expect.any(Number))
  expect(f.pending()).toBe(1)
})

test('a previous startup resolving late cannot compete with the replacement scan', async () => {
  let ready!: () => void
  const barrier = new Promise<void>((resolve) => {
    ready = resolve
  })
  const f = await fixture('send', barrier)
  expect(f.row()?.status).toBe('queued')
  f.start('second', false)
  ready()
  await barrier
  f.replay()
  expect(f.writes).toHaveLength(1)
  expect(f.write(0).begin()).toBe(true)
  await f.write(0).finish()
  expect(f.inputs).toEqual([f.id])
})

test('a previous startup rejecting late cannot cancel the new delivery', async () => {
  let reject!: (error: Error) => void
  const barrier = new Promise<void>((_ok, fail) => {
    reject = fail
  })
  const f = await fixture('send', barrier)
  f.start('second')
  expect(f.write(0).begin()).toBe(true)
  reject(new PtyInactiveError('old run'))
  await barrier.catch(() => {})
  expect(f.row()?.status).toBe('submitted')
  expect(f.pending()).toBe(1)
  await f.write(0).finish()
  expect(f.row()?.deliveredAt).toEqual(expect.any(Number))
})

test('a failed requeue after a known input failure leaves the task recoverable', async () => {
  const f = await fixture('send')
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  f.db.exec(`CREATE TEMP TRIGGER fail_release BEFORE UPDATE OF status ON dispatches
    WHEN NEW.status = 'queued' BEGIN SELECT RAISE(ABORT, 'requeue'); END`)
  expect(f.write(0).begin()).toBe(true)
  await f.write(0).finish(new InboxWriteError(null))
  expect(errors).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ errcode: 1811 })
  )
  expect(f.row()).toMatchObject({ status: 'submitted', deliveredAt: null })
  expect(f.pending()).toBe(1)
  f.db.exec('DROP TRIGGER fail_release')
  f.replay()
  expect(f.write(1).begin()).toBe(true)
  await f.write(1).finish()
  expect(f.inputs).toEqual([f.id])
  expect(f.row()?.deliveredAt).toEqual(expect.any(Number))
})

test('a known write with a failed SQLite stamp is not repeated in that run', async () => {
  const f = await fixture()
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  f.db.exec(`CREATE TEMP TRIGGER fail_stamp BEFORE UPDATE OF delivered_at ON dispatches
      WHEN NEW.delivered_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'delivery'); END`)
  expect(f.write(0).begin()).toBe(true)
  await f.write(0).finish()
  expect(errors).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ errcode: 1811 })
  )
  f.db.exec('DROP TRIGGER fail_stamp')
  expect(f.row()?.deliveredAt).toBeNull()
  f.replay()
  expect(f.writes).toHaveLength(1)
  expect(f.inputs).toEqual([f.id])
  f.start('second')
  expect(f.write(1).begin()).toBe(true)
  await f.write(1).finish()
  expect(f.row()?.deliveredAt).toEqual(expect.any(Number))
})
