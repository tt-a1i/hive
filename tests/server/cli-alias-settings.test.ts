import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { startTestServer } from '../helpers/test-server.js'
import { getUiCookie } from '../helpers/ui-session.js'

const fixture = async () => {
  const server = await startTestServer()
  const root = mkdtempSync(join(tmpdir(), 'hive-alias-settings-'))
  onTestFinished(async () => {
    await server.close()
    rmSync(root, { force: true, recursive: true })
  })
  const url = `${server.baseUrl}/api/settings/command-presets`
  const headers = { cookie: await getUiCookie(server.baseUrl), 'content-type': 'application/json' }
  const save = (input: Record<string, unknown>, id?: string) =>
    fetch(id ? `${url}/${id}` : url, {
      method: id ? 'PATCH' : 'POST',
      headers,
      body: JSON.stringify(input),
    })
  return {
    root,
    save,
    store: server.store,
    remove: (id: string) => fetch(`${url}/${id}`, { method: 'DELETE', headers }),
  }
}

test('CLI alias preserves quoted Windows paths, UNC shares and grouped arguments across edits', async () => {
  const { save } = await fixture()
  const command = String.raw`"C:\Program Files\Tools\recode.cmd" codex "\\server\share\team A" ""`
  const expected = {
    command: String.raw`C:\Program Files\Tools\recode.cmd`,
    args: ['codex', String.raw`\\server\share\team A`, ''],
    base_preset_id: 'codex',
  }
  const created = await save({ id: 'corp', command, base_preset_id: 'codex' })
  expect(created.status).toBe(201)
  expect(await created.json()).toMatchObject(expected)
  const updated = await save({ display_name: 'Corp CLI' }, 'corp')
  expect(updated.status).toBe(200)
  expect(await updated.json()).toMatchObject({ ...expected, display_name: 'Corp CLI' })
  const changed = await save({ command: String.raw`C:\Tools\runner.exe codex` }, 'corp')
  expect(await changed.json()).toMatchObject({
    command: String.raw`C:\Tools\runner.exe`,
    args: ['codex'],
    base_preset_id: 'codex',
  })
})

test('invalid alias data cannot create a broken preset', async () => {
  const { save, store } = await fixture()
  for (const invalid of [
    { command: '"unterminated path' },
    { command: '', args: [] },
    { command: 5 },
    { args: [true] },
    { id: 123 },
    { base_preset_id: false },
  ]) {
    const result = await save({ id: 'bad', command: 'runner', base_preset_id: 'codex', ...invalid })
    expect(result.status).toBe(400)
  }
  expect(store.settings.getCommandPreset('bad')).toBeUndefined()
})

test('a preset referenced by an alias cannot be turned into another alias by PATCH', async () => {
  const { save, store } = await fixture()
  expect((await save({ id: 'base', command: 'custom' })).status).toBe(201)
  expect((await save({ id: 'child', command: 'run custom', base_preset_id: 'base' })).status).toBe(
    201
  )
  expect((await save({ command: 'run codex', base_preset_id: 'codex' }, 'base')).status).toBe(409)
  expect(store.settings.getCommandPreset('base')?.basePresetId).toBeNull()
  expect(store.settings.getCommandPreset('child')?.basePresetId).toBe('base')
})

test('a stopped member keeps its alias until it switches CLI', async () => {
  const { root, store, save, remove } = await fixture()
  const ws = store.createWorkspace(root, 'Alias fixture')
  const member = store.addWorker(ws.id, { name: 'Worker', role: 'coder' })
  const alias = { id: 'corp', command: 'runner codex', base_preset_id: 'codex' }
  expect((await save(alias)).status).toBe(201)
  store.configureAgentLaunch(ws.id, member.id, {
    command: 'runner',
    args: ['codex'],
    commandPresetId: 'corp',
  })
  expect((await remove('corp')).status).toBe(409)
  expect((await save({ base_preset_id: 'claude', command: 'runner claude' }, 'corp')).status).toBe(
    409
  )
  expect((await save({ command: 'different codex' }, 'corp')).status).toBe(409)
  expect(store.settings.getCommandPreset('corp')).toMatchObject({
    basePresetId: 'codex',
    command: 'runner',
    args: ['codex'],
  })
  store.configureAgentLaunch(ws.id, member.id, { command: 'codex', commandPresetId: 'codex' })
  expect((await remove('corp')).status).toBe(204)
  expect(store.settings.getCommandPreset('corp')).toBeUndefined()
})
