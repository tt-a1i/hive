import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import Database from '../../src/server/sqlite.js'
import { saveObservation } from '../helpers/dispatch-experiment/trace.js'
import { removeTestPath } from '../helpers/fs-cleanup.js'
import { inboxReaderCommonJsSource } from '../helpers/inbox.js'
import { startTestServer } from '../helpers/test-server.js'
import { getUiCookie } from '../helpers/ui-session.js'

// A small real TUI receiver. Release the prompt ONLY after both HTTP calls
// return. No fixed delay, replacement PTY, modified clock or forced SQL error.
const receiver =
  inboxReaderCommonJsSource +
  String.raw`
const {watch,existsSync,appendFileSync,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const root=process.argv[2]
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
let buffer='', ready=false
process.stdin.on('data',chunk=>{
  buffer+=chunk
  const end=buffer.indexOf('\x1b[201~')
  if(end<0)return
  if(!ready){
    process.stdout.write('\n[Pasted text #1 +1 lines]\n❯ ')
    ready=true
  }
  const after=buffer.slice(end+6)
  if(!/[\r\n]/.test(after))return
  const input=expandReceivedInbox(buffer.slice(0,end))
  for(const m of input.matchAll(/<hive-message kind="dispatch"[^>]*>\s*dispatch_id: ([a-f0-9-]+)[\s\S]*?<\/hive-message>/g)){
    appendFileSync(join(root,'ids'),m[1]+'\n')
  }
  buffer=''
  ready=false
  process.stdout.write('\nSUBMITTED\n❯ ')
})
process.stdin.resume()
const unlock=()=>{
  if(existsSync(join(root,'go'))){
    watcher.close()
    process.stdout.write('Welcome to Hermes Agent! Type your message or /help for commands.\n❯ ')
  }
}
const watcher=watch(root,unlock)
writeFileSync(join(root,'waiting'),'')
unlock()
`

const experiment = test.runIf(
  process.platform !== 'win32' && process.env.HIVE_DELIVERY_EXPERIMENT === '1'
)
const timeout = 10000

const sender = `
const {execFile}=require('node:child_process')
const {writeFileSync}=require('node:fs')
const {join}=require('node:path')
process.stdin.resume()
execFile('team',['send','Reader','ordinary'],error=>{
  writeFileSync(join(process.argv[2],'sent'),error?'failed':'accepted')
})
`

const cases = [
  { name: 'one start', auto: false, starts: 1, audit: true },
  { name: 'two starts', auto: false, starts: 2, audit: true },
  { name: 'two starts without SQL observation', auto: false, starts: 2, audit: false },
  { name: 'send autostart and one UI start', auto: true, starts: 1, audit: true },
]

experiment.each(cases)('observe $name before one prompt', async ({ name, auto, starts, audit }) => {
  expect(
    existsSync(join(process.cwd(), 'dist/bin/team')),
    'Build the internal team command with pnpm build first'
  ).toBe(true)
  const root = mkdtempSync(join(tmpdir(), 'hive-overlap-'))
  const path = join(root, 'workspace')
  mkdirSync(path)
  writeFileSync(join(root, 'receiver.cjs'), receiver)
  writeFileSync(join(root, 'sender.cjs'), sender)
  writeFileSync(join(root, 'ids'), '')
  const server = await startTestServer({ dataDir: join(root, 'data'), offlineVersionCheck: true })
  const { store, baseUrl } = server
  const db = audit ? new Database(join(server.dataDir, 'runtime.sqlite')) : undefined
  try {
    const workspace = store.createWorkspace(path, 'Overlap').id
    const worker = store.addWorker(workspace, { name: 'Reader', role: 'coder' }).id
    const fromAgentId = `${workspace}:orchestrator`
    const cookie = await getUiCookie(baseUrl)
    const start = async (id: string) => {
      const res = await fetch(`${baseUrl}/api/workspaces/${workspace}/agents/${id}/start`, {
        method: 'POST',
        headers: { cookie },
      })
      expect(res.status).toBe(201)
      return ((await res.json()) as { run_id: string }).run_id
    }
    const configure = () =>
      store.configureAgentLaunch(workspace, worker, {
        command: process.execPath,
        args: [join(root, 'receiver.cjs'), root],
        interactiveCommand: 'hermes',
      })
    db?.exec(`CREATE TABLE observed(id TEXT, state TEXT);
      CREATE TRIGGER observe_delivery AFTER UPDATE OF status, delivered_at ON dispatches
        WHEN NEW.status<>OLD.status OR NEW.delivered_at IS NOT OLD.delivered_at
        BEGIN INSERT INTO observed VALUES (NEW.id, CASE WHEN NEW.delivered_at IS NOT NULL THEN 'stamp' ELSE NEW.status END); END;`)
    if (auto) configure()
    store.configureAgentLaunch(workspace, fromAgentId, {
      command: process.execPath,
      args: [join(root, 'sender.cjs'), root],
    })
    await start(fromAgentId)
    await expect.poll(() => existsSync(join(root, 'sent')), { timeout }).toBe(true)
    expect(readFileSync(join(root, 'sent'), 'utf8')).toBe('accepted')
    const pending = store.listDispatches(workspace)
    expect(pending).toHaveLength(1)
    const [row] = pending
    if (!row) throw new Error('Missing queued dispatch')
    expect(row.status).toBe('queued')
    if (!auto) {
      expect(store.getActiveRunByAgentId(workspace, worker)).toBeUndefined()
      configure()
      await expect.poll(() => Date.now(), { timeout }).toBeGreaterThan(row.createdAt)
    }
    const first = auto ? store.getActiveRunByAgentId(workspace, worker)?.runId : await start(worker)
    await expect.poll(() => existsSync(join(root, 'waiting')), { timeout }).toBe(true)
    if (auto || starts === 2) expect(await start(worker)).toBe(first)
    const run = store.getActiveRunByAgentId(workspace, worker)
    if (!run) throw new Error('Expected worker run')
    expect(run.runId).toBe(first)
    expect(run.startupReadyAt).toBeNull()
    expect(store.getDispatch(workspace, row.id)?.status).toBe('queued')
    const older = row.createdAt < run.startedAt
    expect(run.startedAt).toBeGreaterThanOrEqual(row.createdAt)
    if (!auto) expect(older).toBe(true)
    writeFileSync(join(root, 'go'), '')
    await run.postStartInputReady
    const fence = await store.dispatchTask(workspace, worker, 'fence', { fromAgentId })
    const ids = () => readFileSync(join(root, 'ids'), 'utf8').trim().split('\n')
    await expect.poll(ids, { timeout }).toContain(fence.id)
    const transitions = db
      ?.prepare('SELECT state FROM observed WHERE id=? ORDER BY rowid')
      .all(row.id)
      .map((r) => (r as { state: string }).state)
    const copies = ids().filter((id) => id === row.id).length
    const runs = store.listAgentRuns(worker).length
    expect(runs).toBe(1)
    expect(store.getWorker(workspace, worker).pendingTaskCount).toBe(2)
    expect(store.getDispatch(workspace, row.id)?.deliveredAt).toEqual(expect.any(Number))
    saveObservation(`http-${auto ? 'auto' : starts}${audit ? '' : '-plain'}`, {
      source: 'http-pty',
      name,
      dispatchId: row.id,
      auto,
      starts,
      runs,
      older,
      ageMs: run.startedAt - row.createdAt,
      transitions,
      copies,
      fenceReceipts: ids().filter((id) => id === fence.id).length,
    })
    // Characterization of the current implementation, never a CI contract
    // that duplicates are desirable. The first claim is live at the second
    // scan only when both paths are present AND the row predates the run.
    const overlap = older && (auto || starts === 2)
    expect(ids()).toEqual(overlap ? [row.id, row.id, fence.id] : [row.id, fence.id])
    if (audit)
      expect(transitions).toEqual(
        overlap ? ['submitted', 'queued', 'submitted', 'stamp'] : ['submitted', 'stamp']
      )
    expect(store.listDispatches(workspace).filter((d) => d.id === row.id)).toHaveLength(1)
  } finally {
    db?.close()
    await server.close()
    removeTestPath(root)
  }
})
