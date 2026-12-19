import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { codexDaemonIsolationArgs } from '../../src/server/codex-daemon-isolation.js'
import { removeTestPath } from '../helpers/fs-cleanup.js'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) removeTestPath(root)
})

// A real executable on a private PATH: proves the probe resolves and runs the
// launch command (including Windows .cmd shims), not a mocked child process.
const createFakeCli = (name: string, help: string, exitCode = 0) => {
  const root = mkdtempSync(join(tmpdir(), 'hive-codex-daemon-'))
  roots.push(root)
  const marker = join(root, 'invocations.log')
  const script = join(root, 'cli.cjs')
  writeFileSync(
    script,
    `require('node:fs').appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(${JSON.stringify(help)});
process.exit(${exitCode});
`
  )
  const command = join(root, process.platform === 'win32' ? `${name}.cmd` : name)
  writeFileSync(
    command,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`
  )
  if (process.platform !== 'win32') chmodSync(command, 0o755)
  const env = { PATH: root }
  const invocations = () =>
    existsSync(marker)
      ? readFileSync(marker, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[])
      : []
  return { command, env, invocations, root }
}

const NEW_HELP =
  'Usage: codex [OPTIONS] [PROMPT]\n      --no-daemon\n          Run without daemon\n'
const OLD_HELP =
  'Usage: codex [OPTIONS] [PROMPT]\n  -m, --model <MODEL>\n      --no-daemon-like-text\n'

test('fresh launch prepends --no-daemon when Codex advertises it', async () => {
  const cli = createFakeCli('codex', NEW_HELP)
  const args = ['--dangerously-bypass-approvals-and-sandbox']
  await expect(
    codexDaemonIsolationArgs('codex', 'codex', args, cli.root, cli.env)
  ).resolves.toEqual(['--no-daemon', '--dangerously-bypass-approvals-and-sandbox'])
  expect(args).toEqual(['--dangerously-bypass-approvals-and-sandbox'])
  expect(cli.invocations()).toEqual([['--help']])
})

test('resume launch keeps the global flag before the resume subcommand', async () => {
  const cli = createFakeCli('codex', NEW_HELP)
  const args = [
    '--dangerously-bypass-approvals-and-sandbox',
    'resume',
    'session-1',
    '--config',
    'shell_environment_policy.inherit="all"',
  ]
  await expect(
    codexDaemonIsolationArgs('codex', cli.command, args, cli.root, cli.env)
  ).resolves.toEqual(['--no-daemon', ...args])
})

test('an existing --no-daemon is neither duplicated nor probed', async () => {
  const cli = createFakeCli('codex', NEW_HELP)
  const args = ['resume', 'session-1', '--no-daemon']
  await expect(
    codexDaemonIsolationArgs('codex', 'codex', args, cli.root, cli.env)
  ).resolves.toEqual(args)
  expect(cli.invocations()).toEqual([])
})

test.each([
  { label: 'old help without the flag', help: OLD_HELP, exitCode: 0 },
  { label: 'failing --help', help: NEW_HELP, exitCode: 2 },
])('older Codex keeps its launch args ($label)', async ({ help, exitCode }) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const cli = createFakeCli('codex', help, exitCode)
  const args = ['resume', 'session-1']
  await expect(
    codexDaemonIsolationArgs('codex', 'codex', args, cli.root, cli.env)
  ).resolves.toEqual(args)
  expect(cli.invocations()).toEqual([['--help']])
  if (exitCode === 0) {
    expect(warn).not.toHaveBeenCalled()
  } else {
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('--no-daemon'))
    writeFileSync(join(cli.root, 'cli.cjs'), `process.stdout.write(${JSON.stringify(NEW_HELP)})`)
    await expect(
      codexDaemonIsolationArgs('codex', 'codex', args, cli.root, cli.env)
    ).resolves.toEqual(['--no-daemon', ...args])
  }
})

test('a Codex upgrade at the same path is detected after a cached old answer', async () => {
  const cli = createFakeCli('codex', OLD_HELP)
  await expect(codexDaemonIsolationArgs('codex', 'codex', [], cli.root, cli.env)).resolves.toEqual(
    []
  )
  await expect(codexDaemonIsolationArgs('codex', 'codex', [], cli.root, cli.env)).resolves.toEqual(
    []
  )
  expect(cli.invocations()).toHaveLength(1)
  writeFileSync(
    join(cli.root, 'cli.cjs'),
    `process.stdout.write(${JSON.stringify(`${NEW_HELP}\n# upgraded build\n`)});\n`
  )
  // The probed shim is the executable; an npm reinstall rewrites it.
  writeFileSync(cli.command, `${readFileSync(cli.command, 'utf8')}\n`)
  await expect(codexDaemonIsolationArgs('codex', 'codex', [], cli.root, cli.env)).resolves.toEqual([
    '--no-daemon',
  ])
})

test.each([
  'claude',
  'gemini',
  'opencode',
  null,
])('non-Codex commands are unchanged and never probed (%s)', async (brand) => {
  const cli = createFakeCli(brand ?? 'bash', NEW_HELP)
  const args = ['--yolo']
  await expect(
    codexDaemonIsolationArgs(brand, cli.command, args, cli.root, cli.env)
  ).resolves.toEqual(['--yolo'])
  expect(cli.invocations()).toEqual([])
})

test('a missing Codex executable leaves args for the PTY launch to report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hive-codex-daemon-missing-'))
  roots.push(root)
  await expect(
    codexDaemonIsolationArgs('codex', 'codex', ['resume', 'x'], root, { PATH: root })
  ).resolves.toEqual(['resume', 'x'])
})

test('a hanging --help probe times out, terminates its process tree, and leaves args unchanged', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const root = mkdtempSync(join(tmpdir(), 'hive-codex-daemon-hang-'))
  roots.push(root)
  const script = join(root, 'hang.cjs')
  writeFileSync(script, 'setInterval(() => {}, 1000)\n')
  const command = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex')
  writeFileSync(
    command,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`
  )
  if (process.platform !== 'win32') chmodSync(command, 0o755)
  await expect(
    codexDaemonIsolationArgs(
      'codex',
      'codex',
      ['resume', 's1'],
      root,
      { PATH: root },
      { timeoutMs: 250 }
    )
  ).resolves.toEqual(['resume', 's1'])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('--no-daemon'))
})

test('a shared wrapper probes each prefix separately and inserts the flag before Codex resume', async () => {
  const cli = createFakeCli('runner', OLD_HELP)
  writeFileSync(
    join(cli.root, 'cli.cjs'),
    `process.stdout.write(process.argv.slice(2).join(' ') === 'corp codex --help' ? '--no-daemon' : '--help')`
  )
  const resume = ['resume', 'session-1']
  const launch = (prefix: string[]) =>
    codexDaemonIsolationArgs('codex', cli.command, [...prefix, ...resume], cli.root, cli.env, {
      prefix,
    })
  await expect(launch(['legacy'])).resolves.toEqual(['legacy', ...resume])
  await expect(launch(['corp', 'codex'])).resolves.toEqual([
    'corp',
    'codex',
    '--no-daemon',
    ...resume,
  ])
  await expect(launch(['legacy'])).resolves.toEqual(['legacy', ...resume])
})
