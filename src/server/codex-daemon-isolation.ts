import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { extname } from 'node:path'
import { mergeProcessEnv, resolveCommandPath } from './agent-command-resolver.js'
import { buildCmdCallCommand } from './windows-command-line.js'

// Newer Codex CLIs attach to a shared `app-server --managed-daemon` by default.
// That daemon keeps the environment of whichever process started it, so a
// Hive worker would run tools with a stale HIVE_AGENT_TOKEN (issue #87).
// `--no-daemon` keeps each Hive-managed Codex run in its own process tree.
const NO_DAEMON_FLAG = '--no-daemon'
const NO_DAEMON_HELP = /(?:^|[\s,])--no-daemon(?=$|[\s,=])/mu
const MAX_HELP_BYTES = 1024 * 1024
const PROBE_TIMEOUT_MS = 2000
const KILL_FALLBACK_MS = 500

// A single wrapper can route different prefixes to different Codex versions.
// Also invalidate the cached answer when the executable changes in place.
const supportCache = new Map<string, boolean>()

const isWindowsBatchFile = (path: string) => /^\.(cmd|bat)$/iu.test(extname(path))

const terminateProbeTree = (child: ChildProcess, done: () => void) => {
  const pid = child.pid
  if (process.platform === 'win32' && pid && pid > 0) {
    let completed = false
    const finishKill = () => {
      if (completed) return
      completed = true
      clearTimeout(fallbackTimer)
      done()
    }
    const fallbackTimer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Process already exited.
      }
      finishKill()
    }, KILL_FALLBACK_MS)
    // `cmd.exe` shim launches spawn grandchildren (e.g. `node.exe` -> `codex.exe`).
    // `taskkill /t /f` terminates the entire tree before resolving so no orphan
    // keeps stdout open or locks `cwd` on Windows.
    execFile('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true }, (error) => {
      if (error) {
        try {
          child.kill()
        } catch {
          // Process already exited.
        }
      }
      finishKill()
    })
    return
  }
  if (pid && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {
        // Process already exited.
      }
    }
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      // Process already exited.
    }
  }
  done()
}

const readHelp = (
  path: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  prefix: readonly string[]
) =>
  new Promise<string | null>((resolve) => {
    let settled = false
    let timedOut = false
    let output = ''
    let bytes = 0
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const baseOptions = {
      cwd,
      detached: process.platform !== 'win32',
      env,
      stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
    // Modern Node rejects direct .cmd spawns (CVE-2024-27980); route npm shims
    // through cmd's `call`, matching how Hive launches them in the PTY.
    const helpArgs = [...prefix, '--help']
    const child =
      process.platform === 'win32' && isWindowsBatchFile(path)
        ? spawn(
            env.ComSpec ?? env.COMSPEC ?? 'cmd.exe',
            ['/d', '/s', '/c', `"${buildCmdCallCommand(path, helpArgs)}"`],
            { ...baseOptions, windowsVerbatimArguments: true }
          )
        : spawn(path, helpArgs, baseOptions)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (bytes >= MAX_HELP_BYTES) return
      const remaining = MAX_HELP_BYTES - bytes
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      bytes += slice.length
      output += slice.toString('utf8')
    })
    child.stderr?.resume()
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      if (timedOut) return
      finish(code === 0 ? output : null)
    })

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      terminateProbeTree(child, () => finish(null))
    }, timeoutMs)
  })

const supportsNoDaemon = async (
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  prefix: readonly string[]
) => {
  let path: string
  let key: string
  try {
    path = resolveCommandPath(command, cwd, env)
    const stat = statSync(path)
    key = `${path}\0${stat.mtimeMs}\0${stat.size}\0${JSON.stringify(prefix)}`
  } catch {
    // Missing executable: let the PTY launch report the real startup error.
    return false
  }
  const cached = supportCache.get(key)
  if (cached !== undefined) return cached
  const help = await readHelp(path, cwd, env, timeoutMs, prefix)
  // Unknown (failed/timed-out probe) is not cached; the next start retries.
  if (help === null) {
    console.warn(
      '[hive] Codex help probe failed or timed out. Starting without --no-daemon, so team commands may use a shared daemon. Hive will retry the probe on the next start.'
    )
    return false
  }
  const supported = NO_DAEMON_HELP.test(help)
  supportCache.set(key, supported)
  return supported
}

/**
 * Prepend `--no-daemon` for Codex launches whose executable advertises it in
 * `--help`. Older Codex builds reject unknown flags, so they keep their args.
 * The flag is a global option and is placed before any `resume` subcommand.
 */
export const codexDaemonIsolationArgs = async (
  commandBrand: string | null,
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  {
    prefix = [],
    timeoutMs = PROBE_TIMEOUT_MS,
  }: { prefix?: readonly string[] | undefined; timeoutMs?: number } = {}
): Promise<string[]> => {
  if (commandBrand !== 'codex' || args.includes(NO_DAEMON_FLAG)) return args
  const probeEnv = mergeProcessEnv(process.env, env)
  return (await supportsNoDaemon(command, cwd, probeEnv, timeoutMs, prefix))
    ? [...prefix, NO_DAEMON_FLAG, ...args.slice(prefix.length)]
    : args
}
