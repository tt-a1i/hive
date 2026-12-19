import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAgentManager } from '../../../src/server/agent-manager.js'
import {
  createRuntimeStoreLifecycle,
  createRuntimeStoreServices,
} from '../../../src/server/runtime-store-helpers.js'
import { observeDelivery } from './observe.js'

// Run only in a disposable child of the POSIX experiment. The parent waits
// for THIS boundary *and* an independent receipt before killing the runtime.
const [, , root, stopAt] = process.argv
if (!root || !stopAt || !process.send) throw new Error('Expected a forked experiment runtime')
const agentManager = createAgentManager()
const services = createRuntimeStoreServices({ dataDir: join(root, 'data'), agentManager })
const lifecycle = createRuntimeStoreLifecycle({ services, agentManager })
const workspacePath = join(root, 'workspace')
mkdirSync(workspacePath)
const workspace = services.workspaceStore.createWorkspace(workspacePath, 'Experiment').id
const worker = services.workspaceStore.addWorker(workspace, { name: 'Receiver', role: 'coder' }).id
lifecycle.configureAgentLaunch(workspace, worker, {
  command: process.execPath,
  args: [join(root, 'receiver.cjs'), root],
})
const run = await lifecycle.startAgent(workspace, worker, { hivePort: '0' })
await run.postStartInputReady
if (stopAt === 'stamp-error') {
  // Only this connection, only this temporary database. The real SQLite
  // statement must fail, but the marker must not survive the connection.
  services.db.exec(`CREATE TEMP TRIGGER inject_stamp_error BEFORE UPDATE OF delivered_at ON dispatches
    WHEN NEW.delivered_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'experiment'); END`)
}

const pause = (id: string) => {
  writeFileSync(join(root, 'point.tmp'), JSON.stringify({ workspace, worker, id, stopAt }))
  renameSync(join(root, 'point.tmp'), join(root, 'point.json'))
  // A safety timeout exits with a non-signal status and fails the test.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000)
  process.exit(2)
}
const ops = observeDelivery(services, 'send', (e) => {
  appendFileSync(join(root, 'events'), `${JSON.stringify(e)}\n`)
  if (e.kind !== stopAt) return
  // Let the production catch handler observe the actual SQLite failure.
  if (e.kind === 'stamp-error') queueMicrotask(() => pause(e.id))
  else pause(e.id)
})
await ops.dispatchTask(workspace, worker, 'probe', { fromAgentId: `${workspace}:orchestrator` })
