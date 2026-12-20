import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'

test('runner isolates concurrent CI forks, keeps local runtime tests serial and packaging opt-in', () => {
  const root = mkdtempSync(join(tmpdir(), 'hive-execution-policy-'))
  try {
    for (const dir of [
      'scripts',
      'tests/setup',
      'tests/unit',
      'tests/server',
      'tests/integration',
    ]) {
      mkdirSync(join(root, dir), { recursive: true })
    }
    for (const file of [
      'vitest.config.ts',
      'scripts/run-tests.mjs',
      'tests/setup/vitest.setup.ts',
      'tests/setup/runtime-env.ts',
    ]) {
      copyFileSync(resolve(file), join(root, file))
    }
    symlinkSync(
      resolve('node_modules'),
      join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    writeFileSync(join(root, 'package.json'), '{"type":"module"}')
    for (const [id, peer] of [
      ['a', 'b'],
      ['b', 'a'],
    ]) {
      writeFileSync(
        join(root, `tests/unit/${id}.test.js`),
        `
import {test,expect} from 'vitest';
import {existsSync,writeFileSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
test('parallel ${id}', async()=>{
  writeFileSync('${id}.start','');
  const deadline=Date.now()+10000;
  while(!existsSync('${peer}.start') && Date.now()<deadline) await setTimeout(10);
  expect(existsSync('${peer}.start')).toBe(true);
  writeFileSync('${id}.done','');
  writeFileSync('${id}.env.json',JSON.stringify({data:process.env.HIVE_DATA_DIR,home:process.env.HOME}));
});`
      )
    }
    for (const id of ['one', 'two']) {
      writeFileSync(
        join(root, `tests/server/${id}.test.ts`),
        `
import {test,expect} from 'vitest';
import {existsSync,openSync,closeSync,unlinkSync,writeFileSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
test('serial ${id}',async()=>{
  expect(existsSync('a.done') && existsSync('b.done')).toBe(true);
  const lock=openSync('runtime.lock','wx');
  try {await setTimeout(30);writeFileSync('${id}.done',String(process.pid));}
  finally {closeSync(lock);unlinkSync('runtime.lock');}
});`
      )
    }
    writeFileSync(
      join(root, 'tests/integration/package-tarball.test.ts'),
      "import {test,expect} from 'vitest';test('explicit packaging failure',()=>expect(1).toBe(2));"
    )
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['scripts/run-tests.mjs', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, HIVE_CI_PARALLEL_RUNTIME: '0' },
        timeout: 25_000,
      })
    const normal = run()
    expect(normal.status, normal.stdout + normal.stderr).toBe(0)
    for (const id of ['one', 'two']) expect(existsSync(join(root, `${id}.done`))).toBe(true)
    expect(readFileSync(join(root, 'one.done'), 'utf8')).not.toBe(
      readFileSync(join(root, 'two.done'), 'utf8')
    )
    const environment = JSON.parse(readFileSync(join(root, 'a.env.json'), 'utf8'))
    expect(environment.home).toBe(join(environment.data, 'home'))
    expect(existsSync(environment.data)).toBe(false)
    for (const [id, peer] of [
      ['one', 'two'],
      ['two', 'one'],
    ]) {
      writeFileSync(
        join(root, `tests/server/${id}.test.ts`),
        `
import {test,expect} from 'vitest'
import {existsSync,writeFileSync} from 'node:fs'
import {setTimeout} from 'node:timers/promises'
test('isolated ${id}', async()=>{
  writeFileSync('${id}.json',JSON.stringify({pid: process.pid, data:process.env.HIVE_DATA_DIR,home:process.env.HOME,codex:process.env.CODEX_HOME,xdg:process.env.XDG_CONFIG_HOME}))
  const deadline=Date.now()+5000
  while(!existsSync('${peer}.json') && Date.now()<deadline) await setTimeout(10)
  expect(existsSync('${peer}.json')).toBe(true)
})`
      )
    }
    const parallel = spawnSync(process.execPath, ['scripts/run-tests.mjs', 'tests/server'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, HIVE_CI_PARALLEL_RUNTIME: '1' },
    })
    expect(parallel.status, parallel.stdout + parallel.stderr).toBe(0)
    const info = (id: string) => JSON.parse(readFileSync(join(root, `${id}.json`), 'utf8'))
    const a = info('one')
    const b = info('two')
    expect(a.pid).not.toBe(b.pid)
    expect(a.data).not.toBe(b.data)
    for (const item of [a, b]) {
      expect(item.home).toBe(join(item.data, 'home'))
      expect(item.codex).toBe(join(item.home, '.codex'))
      expect(item.xdg).toBe(join(item.home, '.config'))
      expect(existsSync(item.data)).toBe(false)
    }
    const explicit = run('tests/integration/package-tarball.test.ts')
    expect(explicit.status, explicit.stdout + explicit.stderr).toBe(1)
    expect(explicit.stdout + explicit.stderr).toContain('explicit packaging failure')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 35_000)
