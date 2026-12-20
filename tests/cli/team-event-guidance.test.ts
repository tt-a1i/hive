import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'

test('delivered question hints drive real replies without reopening settled work', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'scripts/check-collaboration-event-guidance.ts'],
    { timeout: 90000 }
  )
  const receipt = JSON.parse(stdout.trim().split('\n').at(-1) ?? '')
  expect(receipt).toEqual({
    peer: 'file-multiline',
    orchestrator: 'direct',
    worker: 'file-single-line',
    answers: 3,
    rejectedReport: 409,
    openDispatches: 0,
  })
}, 95000)
