import type { RuntimeStoreServices } from '../../../src/server/runtime-store-helpers.js'
import { createTeamOperations } from '../../../src/server/team-operations.js'
import { dispatchPorts } from './ports.js'
import type { DeliveryEvent } from './trace.js'

// This observer is limited to dispatchTask against an *already active* run
// and replayQueuedDispatches. In those paths the final submitted-row lookup
// is the input guard. No terminal method is intercepted or substituted.
export function observeDelivery(
  s: RuntimeStoreServices,
  path: DeliveryEvent['path'],
  emit: (e: DeliveryEvent) => void
) {
  const ports = dispatchPorts(s)
  const event = (id: string, kind: DeliveryEvent['kind'], sqliteCode?: number) =>
    emit({
      id,
      kind,
      path,
      attempt: path === 'send' ? 1 : 2,
      ...(sqliteCode === undefined ? {} : { sqliteCode }),
    })
  return createTeamOperations({
    ...ports,
    claimQueuedDispatch(id) {
      const won = ports.claimQueuedDispatch(id)
      event(id, won ? 'claim' : 'miss')
      return won
    },
    reparkClaimedDispatch(id) {
      const changed = ports.reparkClaimedDispatch(id)
      if (changed) event(id, 'requeue')
      return changed
    },
    findOpenDispatchById(workspace, id) {
      const row = ports.findOpenDispatchById(workspace, id)
      event(id, row?.status === 'submitted' ? 'begin' : 'skip')
      return row
    },
    markDispatchDelivered(input) {
      // This callback is reached only after the real write fulfills with true.
      event(input.dispatchId, 'write')
      try {
        s.dispatchLedgerStore.markDelivered(input)
      } catch (error) {
        const code = error instanceof Error && 'errcode' in error ? error.errcode : undefined
        event(input.dispatchId, 'stamp-error', typeof code === 'number' ? code : undefined)
        throw error
      }
      const stored = s.db
        .prepare('SELECT delivered_at AS at FROM dispatches WHERE id=?')
        .get(input.dispatchId) as { at: number | null } | undefined
      if (stored?.at === input.deliveredAt) event(input.dispatchId, 'stamp')
    },
  })
}
