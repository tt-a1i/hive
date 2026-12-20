import type { LiveAgentRun } from './agent-runtime-types.js'
import type { DispatchRecord } from './dispatch-ledger-store.js'
import type { TeamOperationsInput } from './team-operations.js'

type DeliveryPorts = Pick<
  TeamOperationsInput,
  'agentRuntime' | 'findOpenDispatchById' | 'reparkClaimedDispatch'
> & {
  markDispatchDelivered: TeamOperationsInput['markDispatchDelivered']
  requiredSeenSeq: TeamOperationsInput['requiredSeenSeq']
  runtimeClosing: () => boolean
}

// SQL serializes claims within a queued round. Startup recovery can open a
// new round, so both send and replay must also agree on who owns the write.
export const createDispatchDelivery = (ports: DeliveryPorts) => {
  const pending = new Map<string, { run: LiveAgentRun | undefined }>()
  // A failed metrics update cannot undo an actual write. Remember just these
  // exceptions while the live run exists, without retaining the run itself.
  const unstamped = new WeakMap<LiveAgentRun, Set<string>>()

  const writeClaimed = (
    run: LiveAgentRun | undefined,
    dispatch: DispatchRecord,
    senderName: string,
    workerDescription: string,
    onFailure: (error: unknown) => void
  ) => {
    const { id, workspaceId, toAgentId } = dispatch
    const attempt = { run }
    pending.set(id, attempt)
    const ownsClaim = () => pending.get(id) === attempt
    const fail = (error: unknown) => {
      if (!ownsClaim()) return
      pending.delete(id)
      if (!ports.runtimeClosing()) onFailure(error)
    }
    try {
      const delivery = ports.agentRuntime.writeSendPrompt(
        workspaceId,
        toAgentId,
        id,
        senderName,
        workerDescription,
        dispatch.text,
        ports.requiredSeenSeq?.(id, toAgentId) ?? 0,
        {
          beforeWrite: (target) => {
            if (!ownsClaim() || ports.runtimeClosing()) return false
            // A previous input can hold the serial queue across a worker
            // replacement. Protect the PTY actually selected at dequeue.
            attempt.run = target
            return ports.findOpenDispatchById(workspaceId, id)?.status === 'submitted'
          },
        }
      )
      void delivery.write.then((written) => {
        if (!ownsClaim()) return
        pending.delete(id)
        if (!written || ports.runtimeClosing() || !ports.markDispatchDelivered) return
        try {
          ports.markDispatchDelivered({
            dispatchId: id,
            deliveredAt: Date.now(),
            dispatchPayloadBytes: delivery.payloadBytes,
          })
        } catch (error) {
          if (attempt.run) {
            const ids = unstamped.get(attempt.run) ?? new Set<string>()
            ids.add(id)
            unstamped.set(attempt.run, ids)
          }
          console.error('[hive] swallowed:collaborationMetrics.dispatchWrite', error)
        }
      }, fail)
    } catch (error) {
      fail(error)
    }
  }

  return {
    writeClaimed,
    recover(id: string, run: LiveAgentRun) {
      if (pending.get(id)?.run?.runId === run.runId || unstamped.get(run)?.has(id)) return
      // Invalidate an old run's callbacks only after the conditional UPDATE
      // succeeds. A new run can then safely claim even at the same timestamp.
      if (ports.reparkClaimedDispatch(id)) pending.delete(id)
    },
  }
}
