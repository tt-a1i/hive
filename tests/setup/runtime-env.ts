import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, sep } from 'node:path'

// Each runtime file has a fresh fork. Keep its DB and CLI homes under the
// runner's disposable root so cancellation still removes everything.
const root = process.env.HIVE_DATA_DIR
if (!root || process.env.HOME !== join(root, 'home')) {
  throw new Error('Parallel runtime tests require scripts/run-tests.mjs isolation')
}
const dir = mkdtempSync(join(root, 'runtime-'))
mkdirSync(join(dir, 'home'))
for (const key of [
  'HOME',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'CODEX_HOME',
  'HIVE_CLAUDE_PROJECTS_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
]) {
  const value = process.env[key]
  if (!value?.startsWith(root + sep)) throw new Error(`Unisolated test path: ${key}`)
  process.env[key] = dir + value.slice(root.length)
}
process.env.HIVE_DATA_DIR = dir
