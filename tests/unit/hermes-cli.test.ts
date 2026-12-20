import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { writeSlowHermesCli } from '../helpers/hermes-cli.js'

test('Hermes fixture counts a submit even when the next paste arrives in the same read', ({
  onTestFinished,
}) => {
  const bin = mkdtempSync(join(tmpdir(), 'hive-hermes-stream-'))
  onTestFinished(() => rmSync(bin, { recursive: true, force: true }))
  const script = writeSlowHermesCli(bin, 0)
  const paste = (text: string) => `\u001b[200~${text}\u001b[201~`
  const startup = paste('<hive-message kind="startup">ready</hive-message>')
  const dispatch = paste('<hive-message kind="dispatch">dispatch_id: abc</hive-message>')
  const read = (input: string) =>
    execFileSync(process.execPath, [script], {
      input,
      encoding: 'utf8',
      timeout: 5000,
    }).match(/KIND:[^\r\n]+|SUBMITTED/g)
  expect(read(`${startup}\r${dispatch}\r`)).toEqual([
    'KIND:startup',
    'SUBMITTED',
    'KIND:dispatch:abc',
    'SUBMITTED',
  ])
  expect(read(`${startup}${dispatch}\r`)).toEqual(['KIND:startup'])
})
