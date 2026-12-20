import { expect, test } from 'vitest'
import { createDispatchLedgerStore } from '../../src/server/dispatch-ledger-store.js'
import { createDispatchMessageStore } from '../../src/server/dispatch-message-store.js'
import { ConflictError } from '../../src/server/http-errors.js'
import Database from '../../src/server/sqlite.js'
import { initializeRuntimeDatabase } from '../../src/server/sqlite-schema.js'

// Store-level rows include self-addressed input and progress to the owner to
// exercise each exclusion independently of the HTTP layer's routing rules.
const events = ['note', 'question', 'answer', 'self', 'peer', 'progress', 'otherDispatch'] as const
type Event = (typeof events)[number]
const traces = events.flatMap((a) => events.flatMap((b) => events.map((c) => [a, b, c] as const)))

test.each([
  'reported',
  'cancelled',
] as const)('only the first close wins (%s) across every three-message trace with a read after two', (winner) => {
  const db = new Database(':memory:')
  try {
    initializeRuntimeDatabase(db)
    const ledger = createDispatchLedgerStore(db)
    const messages = createDispatchMessageStore(db)
    const target = { workspaceId: 'ws', toAgentId: 'owner', text: 'work' }

    for (const [first, second, last] of traces) {
      const trace = [first, second, 'read', last, winner].join(' → ')
      const dispatchId = ledger.createDispatch(target).id
      const related = ledger.createDispatch({ ...target, relatedToDispatchId: dispatchId })
      ledger.claimQueuedDispatch(dispatchId)
      let sequence = 0
      let required = 0
      const append = (event: Event) => {
        const inbound = event === 'note' || event === 'question' || event === 'answer'
        messages.insert({
          workspaceId: 'ws',
          dispatchId: event === 'otherDispatch' ? related.id : dispatchId,
          fromAgentId: event === 'self' ? 'owner' : 'ws:orchestrator',
          recipientAgentId: event === 'peer' ? 'peer' : 'owner',
          kind: inbound || event === 'progress' ? event : 'note',
          sourceDispatchId: null,
          replyTo: null,
          text: event,
        })
        if (event !== 'otherDispatch') sequence++
        if (inbound) required = sequence
      }
      const report = (seenSeq: number) =>
        ledger.markReportedByWorker({
          workspaceId: 'ws',
          toAgentId: 'owner',
          dispatchId,
          seenSeq,
          artifacts: [],
          reportText: 'done',
        })
      const cancel = () => ledger.markCancelled({ workspaceId: 'ws', dispatchId, reason: 'stop' })

      append(first)
      append(second)
      const read = messages.requiredSeenSeq(dispatchId, 'owner')
      expect(read, trace).toBe(required)
      append(last)
      // Attempt the old read before querying the new watermark.
      if (read !== required) expect(() => report(read), trace).toThrow(ConflictError)
      expect(() => report(required + 1), trace).toThrow(ConflictError)
      expect(ledger.getDispatch('ws', dispatchId), trace).toMatchObject({
        status: 'submitted',
        reportText: null,
        seenSeq: 0,
      })
      expect(messages.requiredSeenSeq(dispatchId, 'owner'), trace).toBe(required)
      if (winner === 'reported') {
        expect(report(required)?.status, trace).toBe('reported')
        expect(cancel(), trace).toBeUndefined()
      } else {
        expect(cancel()?.status, trace).toBe('cancelled')
        expect(report(required), trace).toBeUndefined()
      }
      expect(ledger.getDispatch('ws', dispatchId), trace).toMatchObject({
        status: winner,
        reportText: winner === 'reported' ? 'done' : 'stop',
        seenSeq: winner === 'reported' ? required : 0,
      })
    }
  } finally {
    db.close()
  }
})
