import { describe, expect, test } from 'vitest'

import { createAgentInbox } from '../../src/server/agent-inbox.js'
import { buildDispatchMessagePayload } from '../../src/server/dispatch-message-payload.js'
import type { DispatchMessageRecord } from '../../src/shared/team-collaboration.js'
import { expandInboxReferences } from '../helpers/inbox.js'

const message = (overrides: Partial<DispatchMessageRecord> = {}): DispatchMessageRecord => ({
  createdAt: 1,
  deliveredAt: null,
  deliveryError: null,
  deliveryState: 'delivering',
  dispatchId: 'd1',
  fromAgentId: 'ws:orchestrator',
  id: 'm1',
  kind: 'note',
  recipientAgentId: 'worker-1',
  replyTo: null,
  sequence: 2,
  sourceDispatchId: null,
  text: 'please also cover logout',
  workspaceId: 'ws',
  ...overrides,
})

describe('buildDispatchMessagePayload', () => {
  test('emits a single-line inline envelope (<= 400 chars) for short messages and interpolates N into --seen advice for workers', () => {
    const payload = buildDispatchMessagePayload(message(), 2)
    expect(payload).not.toMatch(/[\r\n]/)
    expect(payload.length).toBeLessThanOrEqual(400)
    expect(payload.startsWith('<hive-message kind="note" message="m1" dispatch="d1">')).toBe(true)
    expect(payload).toContain('required_seen_seq: 2')
    expect(payload).toContain('use `--seen 2`')
    expect(payload).toContain('team messages --dispatch d1')
  })

  test('keeps the sender responsibility in a short peer envelope', () => {
    const payload = buildDispatchMessagePayload(
      message({ fromAgentId: 'alice', recipientAgentId: 'bob', sourceDispatchId: 'alice-task-2' }),
      0
    )
    expect(payload).not.toMatch(/[\r\n]/)
    expect(payload).toContain('dispatch="d1"')
    expect(payload).toContain('source_dispatch_id: alice-task-2')
    expect(payload.length).toBeLessThanOrEqual(400)
  })

  test('retains a source dispatch that makes the complete envelope exceed the inline limit', () => {
    const source = 'a'.repeat(300)
    const payload = buildDispatchMessagePayload(message({ sourceDispatchId: source }), 0)
    expect(payload).toContain('\n')
    expect(payload).toContain(`source_dispatch_id: ${source}`)
    expect(payload).toContain('please also cover logout')
  })

  test('omits required_seen_seq when 0 or when the recipient is the orchestrator', () => {
    const toOrch = buildDispatchMessagePayload(
      message({ kind: 'question', fromAgentId: 'worker-1', recipientAgentId: 'ws:orchestrator' }),
      2
    )
    expect(toOrch).not.toMatch(/[\r\n]/)
    expect(toOrch.length).toBeLessThanOrEqual(400)
    expect(toOrch).not.toContain('required_seen_seq:')
    expect(toOrch).not.toContain('--seen')
    expect(toOrch).toContain('please also cover logout')
    expect(toOrch).toContain('team reply m1 --stdin')

    const zeroWatermark = buildDispatchMessagePayload(message(), 0)
    expect(zeroWatermark).not.toContain('required_seen_seq:')
    expect(zeroWatermark).not.toContain('--seen')
  })

  test('falls back to multiline envelope for multiline or long messages while retaining required_seen_seq', () => {
    const payload = buildDispatchMessagePayload(
      message({ kind: 'question', sequence: 3, text: 'question line 1\nquestion line 2' }),
      3
    )
    expect(payload).toContain('\n')
    expect(payload.split('\n')[0]).toBe('<hive-message kind="question" message="m1" dispatch="d1">')
    expect(payload).toContain('required_seen_seq: 3')
    expect(payload).toContain('use `--seen 3`')
  })
})

test.each([
  399, 400, 401,
])('routes peer questions by the entire escaped envelope (%i UTF-16 code units)', (length) => {
  const inbox = createAgentInbox()
  try {
    const build = (text: string) =>
      buildDispatchMessagePayload(
        message({ fromAgentId: 'peer', sourceDispatchId: 'd0', kind: 'question', text }),
        2
      )
    const padding = 'x'.repeat(length - build('📎&').length)
    const payload = build(`📎&${padding}`)
    const delivered = inbox.prepare('ws', payload)
    if (length <= 400) {
      expect(payload).toHaveLength(length)
      expect(delivered).toBe(payload)
    } else {
      expect(payload).toContain('\n')
      expect(delivered).toMatch(/^\[hive-inbox /)
    }
    const body = expandInboxReferences(delivered)
    expect(body).toBe(payload)
    expect(body).toContain(`📎&amp;${padding}`)
    expect(body).toContain('source_dispatch_id: d0')
    expect(body).toContain('Reply: team reply m1 --stdin')
    expect(body).toContain('required_seen_seq: 2')
    expect(body).toContain('--seen 2')
  } finally {
    inbox.close()
  }
})

test('the inbox independently diverts oversized or control-bearing strings without losing content', () => {
  const inbox = createAgentInbox()
  try {
    for (const length of [399, 400]) {
      const text = 'x'.repeat(length)
      expect(inbox.prepare('ws', text)).toBe(text)
    }
    for (const text of [
      'x'.repeat(401),
      'a\tb',
      'a\nb',
      'a\rb',
      'a\u2028b',
      'a\u2029b',
      'a\u0085b',
    ]) {
      const delivered = inbox.prepare('ws', text)
      expect(delivered).toMatch(/^\[hive-inbox /)
      expect(expandInboxReferences(delivered)).toBe(text)
    }
  } finally {
    inbox.close()
  }
})
