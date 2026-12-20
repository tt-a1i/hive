import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { inboxReaderCommonJsSource } from '../helpers/inbox.js'
import { startTestServer } from '../helpers/test-server.js'
import { getUiCookie } from '../helpers/ui-session.js'

// A real interactive child. Hold readiness until all callers have the same
// run. Count only complete dispatch envelopes, never quoted recovery text.
const receiver =
  inboxReaderCommonJsSource +
  String.raw`
const { watch, existsSync, appendFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const root = process.argv[2]
if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
let buffer = '', pasted = false
process.stdin.on('data', chunk => {
  buffer += chunk
  const input = expandReceivedInbox(buffer)
  const end = buffer.indexOf('\x1b[201~')
  const unbracketed = process.platform === 'win32' && input.includes('</hive-message>')
  if (end < 0 && !unbracketed) return
  if (!pasted) {
    process.stdout.write('\n[Pasted text #1 +1 lines]\n❯ ')
    pasted = true
  }
  const submitted = end < 0 ? /^[\r\n]+$/.test(chunk) : /[\r\n]/.test(buffer.slice(end + 6))
  if (!submitted) return
  for (const match of input.matchAll(/<hive-message kind="dispatch"[^>]*>\s*dispatch_id: ([a-f0-9-]+)[\s\S]*?<\/hive-message>/g)) {
    appendFileSync(join(root, 'receipts'), match[1] + '\n')
  }
  buffer = ''
  pasted = false
  process.stdout.write('\nSUBMITTED\n❯ ')
})
const ready = () => {
  if (!existsSync(join(root, 'go'))) return
  watcher.close()
  process.stdout.write('Welcome to Hermes Agent! Type your message or /help for commands.\n❯ ')
}
const watcher = watch(root, ready)
writeFileSync(join(root, 'waiting'), '')
ready()
`

test.each([
  'desktop',
  'send',
])('%s start then desktop start delivers each dispatch once, in order', async (first) => {
  const server = await startTestServer({ offlineVersionCheck: true })
  const { store, baseUrl, dataDir } = server
  try {
    const path = join(dataDir, 'workspace')
    mkdirSync(path)
    writeFileSync(join(path, 'receiver.cjs'), receiver)
    const receipt = join(path, 'receipts')
    writeFileSync(receipt, '')
    const workspace = store.createWorkspace(path, 'Replay').id
    const worker = store.addWorker(workspace, { name: 'Reader', role: 'coder' }).id
    const sender = `${workspace}:orchestrator`
    const cookie = await getUiCookie(baseUrl)
    const start = async (id: string) => {
      const response = await fetch(`${baseUrl}/api/workspaces/${workspace}/agents/${id}/start`, {
        method: 'POST',
        headers: { cookie },
      })
      expect(response.status).toBe(201)
      return ((await response.json()) as { run_id: string }).run_id
    }
    const send = async (text: string) => {
      const response = await fetch(`${baseUrl}/api/team/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project_id: workspace,
          from_agent_id: sender,
          token: store.peekAgentToken(sender),
          to: 'Reader',
          text,
        }),
      })
      expect(response.status).toBe(202)
      return ((await response.json()) as { dispatch_id: string }).dispatch_id
    }
    store.configureAgentLaunch(workspace, sender, {
      command: process.execPath,
      args: ['-e', 'process.stdin.resume()'],
    })
    await start(sender)
    const parked = await send('parked')
    const row = store.getDispatch(workspace, parked)
    if (!row) throw new Error('Expected a parked dispatch')
    expect(row.status).toBe('queued')
    store.configureAgentLaunch(workspace, worker, {
      command: process.execPath,
      args: [join(path, 'receiver.cjs'), path],
      interactiveCommand: 'hermes',
    })
    // The older row makes both races deterministic even if the new send
    // and its automatic worker start happen in the same millisecond.
    await expect.poll(() => Date.now()).toBeGreaterThan(row.createdAt)
    const expected = [parked]
    if (first === 'send') expected.push(await send('auto-start'))
    else await start(worker)
    await expect.poll(() => existsSync(join(path, 'waiting')), { timeout: 10000 }).toBe(true)
    const run = store.getActiveRunByAgentId(workspace, worker)
    if (!run) throw new Error('Expected a live worker')
    expect(run.startedAt).toBeGreaterThan(row.createdAt)
    expect(await start(worker)).toBe(run.runId)
    expect(run.startupReadyAt).toBeNull()
    writeFileSync(join(path, 'go'), '')
    await run.postStartInputReady

    // The trailing dispatch crosses the same serial input queue. Waiting
    // for it prevents an early single receipt from hiding a second copy.
    const fence = await send('fence')
    expected.push(fence)
    const ids = () => readFileSync(receipt, 'utf8').split('\n').filter(Boolean)
    await expect.poll(ids, { timeout: 10000 }).toContain(fence)
    expect(ids()).toEqual(expected)
    expect(store.listAgentRuns(worker)).toHaveLength(1)
    expect(store.getWorker(workspace, worker).pendingTaskCount).toBe(expected.length)
    for (const id of expected) {
      await expect
        .poll(() => store.getDispatch(workspace, id))
        .toMatchObject({
          status: 'submitted',
          deliveredAt: expect.any(Number),
        })
    }
  } finally {
    await server.close()
  }
}, 30000)
