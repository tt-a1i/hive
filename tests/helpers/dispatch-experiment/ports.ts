import type { RuntimeStoreServices } from '../../../src/server/runtime-store-helpers.js'
import type { TeamOperationsInput } from '../../../src/server/team-operations.js'

// Bind the production stores, exactly as runtime-store-helpers does for ordinary
// dispatches. Tests can pause the ledger calls without replacing PTY I/O.
export function dispatchPorts(s: RuntimeStoreServices): TeamOperationsInput {
  const ledger = s.dispatchLedgerStore
  return {
    agentRuntime: s.agentRuntime,
    workspaceStore: s.workspaceStore,
    workflowDispatchAwaiter: s.workflowDispatchAwaiter,
    reportOutbox: s.reportOutbox,
    createDispatch: ledger.createDispatch,
    deleteDispatch: ledger.deleteDispatch,
    findOpenDispatch: ledger.findOpenDispatch,
    findOpenDispatchById: ledger.findOpenDispatchById,
    listOpenWorkspaceDispatches: ledger.listOpenWorkspaceDispatches,
    markDispatchCancelled: ledger.markCancelled,
    markDispatchReportedByWorker: ledger.markReportedByWorker,
    claimQueuedDispatch: ledger.claimQueuedDispatch,
    reparkClaimedDispatch: ledger.reparkClaimedDispatch,
    markDispatchDelivered: ledger.markDelivered,
    insertMessage: s.messageLogStore.insertMessage,
    deleteMessage: s.messageLogStore.deleteMessage,
    requiredSeenSeq: s.dispatchMessageStore.requiredSeenSeq,
    runDataMutation: (mutation) => s.db.transaction(mutation)(),
    isRuntimeClosing: s.isRuntimeClosing,
  }
}
