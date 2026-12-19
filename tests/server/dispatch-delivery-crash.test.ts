import { fork } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, onTestFinished, test } from 'vitest'
import { createAgentManager } from '../../src/server/agent-manager.js'
import { createDispatchLedgerStore } from '../../src/server/dispatch-ledger-store.js'
import {
  createRuntimeStoreLifecycle,
  createRuntimeStoreServices,
} from '../../src/server/runtime-store-helpers.js'
import Database from '../../src/server/sqlite.js'
import { observeDelivery } from '../helpers/dispatch-experiment/observe.js'
import { type DeliveryEvent, saveTrace } from '../helpers/dispatch-experiment/trace.js'
import { removeTestPath } from '../helpers/fs-cleanup.js'
import { inboxReaderCommonJsSource } from '../helpers/inbox.js'
import { startTestServer } from '../helpers/test-server.js'
import { getUiCookie } from '../helpers/ui-session.js'

// Real child of the PTY. Ignore role guidance and quoted recovery summaries.
// A receipt is one complete dispatch envelope, NOT a model action.
const receiver =
  inboxReaderCommonJsSource +
  String.raw`
const {appendFileSync,existsSync,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const root=process.argv[2]
const attempt=existsSync(join(root,'restart'))?2:1
process.on('exit',()=>writeFileSync(join(root,'exited-'+attempt),''))
process.on('SIGHUP',()=>process.exit(0))
process.stdin.on('error',()=>process.exit(0))
process.stdin.on('end',()=>process.exit(0))
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
let raw='', count=0
process.stdin.on('data',chunk=>{
  raw+=chunk
  const messages=Array.from(expandReceivedInbox(raw).matchAll(/<hive-message kind="dispatch"[^>]*>\s*dispatch_id: ([a-f0-9-]+)[\s\S]*?<\/hive-message>/g))
  for(;count<messages.length;count++){
    const id=messages[count][1]
    appendFileSync(join(root,'events'),JSON.stringify({id,kind:'receipt',attempt,path:attempt===1?'send':'replay'})+'\n')
  }
})
process.stdin.resume()
writeFileSync(join(root,'ready-'+attempt),'')
`

type Point = { id: string; workspace: string; worker: string; stopAt: string }
const experiment = test.runIf(
  process.platform !== 'win32' && process.env.HIVE_DELIVERY_EXPERIMENT === '1'
)
const timeout = 10000
const stages = ['claim', 'write', 'stamp', 'stamp-error'] as const
type Stage = (typeof stages)[number]

async function crashAt(stage: Stage) {
  const root = mkdtempSync(join(tmpdir(), 'hive-dispatch-crash-'))
  const dataDir = join(root, 'data')
  const eventFile = join(root, 'events')
  writeFileSync(join(root, 'receiver.cjs'), receiver)
  writeFileSync(eventFile, '')
  const events = (): DeliveryEvent[] =>
    readFileSync(eventFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  const record = (e: DeliveryEvent) => appendFileSync(eventFile, `${JSON.stringify(e)}\n`)
  const source = fileURLToPath(
    new URL('../helpers/dispatch-experiment/crash-runtime.ts', import.meta.url)
  )
  const child = fork(source, [root, stage], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  const exited = once(child, 'exit')
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    removeTestPath(root)
  })
  await expect
    .poll(() => existsSync(join(root, 'point.json')) && existsSync(join(root, 'ready-1')), {
      timeout,
    })
    .toBe(true)
  const point: Point = JSON.parse(readFileSync(join(root, 'point.json'), 'utf8'))
  const { workspace, worker, id } = point
  expect(point.stopAt).toBe(stage)
  const receipts = () =>
    events()
      .filter((e) => e.id === id && e.kind === 'receipt')
      .map((e) => e.attempt)
  if (stage !== 'claim') await expect.poll(receipts, { timeout }).toEqual([1])
  expect(child.kill('SIGKILL')).toBe(true)
  expect(await exited).toEqual([null, 'SIGKILL'])
  record({ id, kind: 'crash', attempt: 1, path: 'send' })
  await expect.poll(() => existsSync(join(root, 'exited-1')), { timeout }).toBe(true)
  expect(receipts()).toEqual(stage === 'claim' ? [] : [1])

  // Inspect the durable record before any startup code runs. A later, distinct
  // dispatch is an ordering fence for the negative no-replay assertion.
  const db = new Database(join(dataDir, 'runtime.sqlite'))
  let fence: string
  try {
    const ledger = createDispatchLedgerStore(db)
    expect(ledger.getDispatch(workspace, id)).toMatchObject({
      status: 'submitted',
      deliveredAt: stage === 'stamp' ? expect.any(Number) : null,
    })
    fence = ledger.createDispatch({
      workspaceId: workspace,
      fromAgentId: `${workspace}:orchestrator`,
      toAgentId: worker,
      text: 'fence',
    }).id
  } finally {
    db.close()
  }
  writeFileSync(join(root, 'restart'), '')
  record({ id, kind: 'restart', attempt: 2, path: 'replay' })
  const awaitFence = () =>
    expect
      .poll(
        () =>
          events()
            .filter((e) => e.kind === 'receipt' && e.id === fence)
            .map((e) => e.attempt),
        { timeout }
      )
      .toEqual([2])
  return { dataDir, workspace, worker, id, record, events, receipts, awaitFence }
}

experiment.each(stages)(
  'crash at %s, then manually start against the same SQLite file',
  async (stage) => {
    const f = await crashAt(stage)
    const agentManager = createAgentManager()
    const s = createRuntimeStoreServices({ agentManager, dataDir: f.dataDir })
    s.teamOps = observeDelivery(s, 'replay', f.record)
    const lifecycle = createRuntimeStoreLifecycle({ agentManager, services: s })
    try {
      expect(s.workspaceStore.getWorker(f.workspace, f.worker).status).toBe('stopped')
      expect(s.agentRuntime.getActiveRunByAgentId(f.workspace, f.worker)).toBeUndefined()
      await lifecycle.startAgent(f.workspace, f.worker, { hivePort: '0' })
      await f.awaitFence()
      const row = () => s.dispatchLedgerStore.getDispatch(f.workspace, f.id)
      await expect.poll(() => row()?.deliveredAt, { timeout }).toEqual(expect.any(Number))
      expect(row()?.status).toBe('submitted')
      const trace = f.events().filter((e) => e.id === f.id)
      const result = saveTrace(`crash-${stage}`, 'pty', trace)
      if (stage === 'stamp-error') {
        expect(trace.find((e) => e.kind === 'stamp-error')).toMatchObject({
          sqliteCode: 1811, // SQLITE_CONSTRAINT_TRIGGER from the injected RAISE(ABORT).
        })
      }
      const attempts = stage === 'claim' ? [2] : stage === 'stamp' ? [1] : [1, 2]
      expect(f.receipts()).toEqual(attempts)
      expect(trace.filter((e) => e.kind === 'claim').map((e) => e.attempt)).toEqual(
        stage === 'stamp' ? [1] : [1, 2]
      )
      expect(trace.filter((e) => e.kind === 'stamp').map((e) => e.attempt)).toEqual(
        stage === 'stamp' ? [1] : [2]
      )
      expect(result).toEqual({
        violations: [],
        writes: attempts.length,
        receipts: attempts.length,
        repeatedWrite: attempts.length > 1,
        unknown: stage === 'stamp' ? [] : [1],
      })
    } finally {
      await lifecycle.close()
    }
  }
)

// Independent control: use unmodified server wiring and the same authenticated
// HTTP start the desktop invokes, with no observation decorators after restart.
experiment('a real HTTP restart repeats the same pre-stamp envelope', async () => {
  const f = await crashAt('write')
  const server = await startTestServer({ dataDir: f.dataDir, offlineVersionCheck: true })
  try {
    expect(server.store.getWorker(f.workspace, f.worker).status).toBe('stopped')
    const response = await fetch(
      `${server.baseUrl}/api/workspaces/${f.workspace}/agents/${f.worker}/start`,
      {
        method: 'POST',
        headers: { cookie: await getUiCookie(server.baseUrl) },
      }
    )
    expect(response.status).toBe(201)
    await f.awaitFence()
    expect(f.receipts()).toEqual([1, 2])
    const rows = server.store.listDispatches(f.workspace).filter((d) => d.id === f.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'submitted', deliveredAt: expect.any(Number) })
  } finally {
    await server.close()
  }
})
