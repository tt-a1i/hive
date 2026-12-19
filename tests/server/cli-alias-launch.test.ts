import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

import { runHiveCommand } from '../../src/cli/hive.js'
import { buildAgentRunBootstrap } from '../../src/server/agent-run-bootstrap.js'
import { removeTestPath } from '../helpers/fs-cleanup.js'
import { getUiCookie } from '../helpers/ui-session.js'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

test('native CLI and multiple named aliases coexist and launch real PTYs independently', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hive-cli-alias-'))
  const workspacePath = join(root, 'workspace')
  const binDir = join(root, 'bin')
  const argvLog = join(root, 'argv.jsonl')
  mkdirSync(workspacePath)
  mkdirSync(binDir)
  writeFileSync(argvLog, '')

  const writeExecutable = (name: string) => {
    const scriptPath = join(root, `receiver-${name}.cjs`)
    writeFileSync(
      scriptPath,
      `const { appendFileSync } = require('node:fs')
if (process.argv.includes('--help')) {
  const wrapped = ${JSON.stringify(name)} === 'recode' && process.argv.slice(2).join(' ') === 'codex --help'
  process.stdout.write(wrapped ? 'Options: --no-daemon' : 'Options: --help')
  process.exit(0)
}
appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify({
  executable: ${JSON.stringify(name)},
  agentId: process.env.HIVE_AGENT_ID,
  args: process.argv.slice(2),
}) + '\\n')
process.stdout.write('❯\\r\\n')
if (process.stdin.isTTY) process.stdin.setRawMode(true)
let pending = ''
let receivedDispatch = false
process.stdin.on('data', chunk => {
  pending += chunk.toString('utf8')
  const end = pending.indexOf('\\x1b[201~')
  if (end !== -1) {
    receivedDispatch = pending.slice(0, end).includes('ALIAS_DISPATCH_PROBE')
    pending = pending.slice(end + 6)
    process.stdout.write('\\r\\n[Pasted text #1 +1 lines]\\r\\n❯\\r\\n')
  }
  if (receivedDispatch && /[\\r\\n]/.test(pending)) {
    process.stdout.write('ALIAS_DISPATCH_SUBMITTED\\r\\n')
    receivedDispatch = false
  }
})
process.stdin.resume()
`
    )
    const file = join(binDir, process.platform === 'win32' ? `${name}.cmd` : name)
    writeFileSync(
      file,
      process.platform === 'win32'
        ? `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`
    )
    if (process.platform !== 'win32') chmodSync(file, 0o755)
  }
  for (const name of ['codex', 'recode', 'mycodex']) writeExecutable(name)

  const systemBin =
    process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
      : '/usr/bin:/bin'
  vi.stubEnv('PATH', `${binDir}${delimiter}${dirname(process.execPath)}${delimiter}${systemBin}`)
  vi.stubEnv('HIVE_DATA_DIR', join(root, 'data'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CODEX_HOME', join(root, '.codex'))

  const hive = await runHiveCommand(['--port', '0', '--no-open'])
  const base = `http://127.0.0.1:${hive.port}`
  const entries = () =>
    readFileSync(argvLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { agentId: string; args: string[]; executable: string })

  try {
    const headers = { 'content-type': 'application/json', cookie: await getUiCookie(base) }
    for (const [id, command, expectedCommand, expectedArgs] of [
      ['recode-codex', 'recode codex', 'recode', ['codex']],
      ['mycodex-alias', 'mycodex', 'mycodex', []],
    ] as const) {
      const created = await fetch(`${base}/api/settings/command-presets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id, command, base_preset_id: 'codex' }),
      })
      expect(created.status).toBe(201)
      await expect(created.json()).resolves.toMatchObject({
        id,
        command: expectedCommand,
        args: expectedArgs,
        base_preset_id: 'codex',
        available: true,
      })
    }

    const duplicate = await fetch(`${base}/api/settings/command-presets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'Codex', command: 'recode codex', base_preset_id: 'codex' }),
    })
    expect(duplicate.status).toBe(409)

    const created = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        path: workspacePath,
        name: 'Alias E2E',
        autostart_orchestrator: true,
        command_preset_id: 'codex',
      }),
    })
    expect(created.status).toBe(201)
    const workspace = (await created.json()) as { id: string; path: string }
    const orchestratorId = `${workspace.id}:orchestrator`

    const workerResponse = await fetch(`${base}/api/workspaces/${workspace.id}/workers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Coder',
        role: 'coder',
        command_preset_id: 'recode-codex',
        autostart: true,
      }),
    })
    expect(workerResponse.status).toBe(201)
    const worker = (await workerResponse.json()) as { id: string; command_preset_id: string }
    expect(worker.command_preset_id).toBe('codex')

    const resumed = buildAgentRunBootstrap(
      { id: workspace.id, path: workspacePath } as never,
      worker.id,
      {
        command: 'recode',
        args: ['codex'],
        commandPresetId: 'recode-codex',
      },
      {
        getLastSessionId: () => 'session-1',
        setLastSessionId: () => {},
        clearLastSessionId: () => {},
      },
      (id) => hive.store.settings.getCommandPreset(id)
    ).startConfig
    expect(resumed).toMatchObject({
      command: 'recode',
      interactiveCommand: 'codex',
      args: ['codex', '--dangerously-bypass-approvals-and-sandbox', 'resume', 'session-1'],
    })

    const token = hive.store.peekAgentToken(orchestratorId)
    const spawnResponse = await fetch(`${base}/api/team/spawn`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: workspace.id,
        from_agent_id: orchestratorId,
        token,
        role: 'reviewer',
        name: 'Reviewer',
        cli: 'mycodex-alias',
      }),
    })
    expect(spawnResponse.status).toBe(201)
    const spawned = (await spawnResponse.json()) as { worker_id: string }
    const sendResponse = await fetch(`${base}/api/team/send`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: workspace.id,
        from_agent_id: orchestratorId,
        token,
        to: 'Reviewer',
        text: 'ALIAS_DISPATCH_PROBE',
      }),
    })
    expect(sendResponse.status).toBe(202)

    await expect
      .poll(
        () =>
          [orchestratorId, worker.id, spawned.worker_id].every((agentId) =>
            Boolean(hive.store.getActiveRunByAgentId(workspace.id, agentId)?.startupReadyAt)
          ),
        { timeout: 10_000 }
      )
      .toBe(true)

    await expect
      .poll(() => hive.store.getActiveRunByAgentId(workspace.id, spawned.worker_id)?.output, {
        timeout: 5000,
      })
      .toContain('ALIAS_DISPATCH_SUBMITTED')
    for (const id of [worker.id, spawned.worker_id]) {
      expect(
        hive.store.listTerminalRuns(workspace.id).find((run) => run.agent_id === id)
          ?.terminal_input_profile
      ).toBe('codex')
    }

    const review = await fetch(`${base}/api/team/review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: workspace.id,
        from_agent_id: orchestratorId,
        token,
        cli: 'recode-codex',
        model: 'review-model',
        focus: 'CLI arguments',
        name: 'Inspector',
      }),
    })
    expect(review.status).toBe(201)
    const reviewer = hive.store
      .listWorkers(workspace.id)
      .find((member) => member.name === 'Inspector')
    if (!reviewer) throw new Error('Expected the alias reviewer to be created')
    const byAgent = new Map(entries().map((entry) => [entry.agentId, entry]))
    expect(byAgent.get(orchestratorId)).toMatchObject({
      executable: 'codex',
      args: ['--dangerously-bypass-approvals-and-sandbox'],
    })
    expect(byAgent.get(worker.id)).toMatchObject({
      executable: 'recode',
      args: ['codex', '--no-daemon', '--dangerously-bypass-approvals-and-sandbox'],
    })
    expect(byAgent.get(reviewer.id)).toMatchObject({
      executable: 'recode',
      args: [
        'codex',
        '--no-daemon',
        '--dangerously-bypass-approvals-and-sandbox',
        '--model',
        'review-model',
      ],
    })
    expect(byAgent.get(spawned.worker_id)).toMatchObject({
      executable: 'mycodex',
      args: ['--dangerously-bypass-approvals-and-sandbox'],
    })

    const removed = await fetch(`${base}/api/settings/command-presets/mycodex-alias`, {
      method: 'DELETE',
      headers,
    })
    expect(removed.status).toBe(409)
    expect(hive.store.settings.getCommandPreset('mycodex-alias')?.basePresetId).toBe('codex')
    expect(hive.store.settings.getCommandPreset('codex')?.isBuiltin).toBe(true)
  } finally {
    await hive.close()
    removeTestPath(root)
  }
}, 30_000)
