import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// A trace describes ONE dispatch. Attempts and input receipts are observation-only.
// Event order is the order of observation, not a claim about kernel scheduling.
export interface DeliveryEvent {
  id: string
  attempt: number
  path: 'send' | 'replay'
  sqliteCode?: number
  kind:
    | 'claim'
    | 'miss'
    | 'begin'
    | 'skip'
    | 'write'
    | 'fail'
    | 'stamp'
    | 'stamp-error'
    | 'requeue'
    | 'report'
    | 'cancel'
    | 'receipt'
    | 'crash'
    | 'restart'
}

export function checkDelivery(events: readonly DeliveryEvent[]) {
  const violations: string[] = []
  const unknown = new Set<number>()
  const started = new Set<number>()
  const wrote = new Set<number>()
  const failed = new Set<number>()
  const claimed = new Map<number, DeliveryEvent['path']>()
  const seen = new Set<number>()
  let owner: number | undefined
  let lostOnCrash: number | undefined
  let stamped = false
  let closed = false
  let down = false
  let writes = 0
  let receipts = 0
  for (const { kind, attempt, path, id } of events) {
    if (id !== events[0]?.id) violations.push('wrong-dispatch')
    if (down && kind !== 'restart' && kind !== 'receipt') violations.push('runtime-down')
    const current = owner === attempt && claimed.get(attempt) === path
    switch (kind) {
      case 'claim':
        if (owner !== undefined || closed || claimed.has(attempt))
          violations.push('claim-without-queue')
        claimed.set(attempt, path)
        owner = attempt
        break
      case 'miss':
        break
      case 'begin':
        if (!current || closed || started.has(attempt)) violations.push('invalid-begin')
        started.add(attempt)
        break
      case 'skip':
        if (!current || started.has(attempt) || !closed) violations.push('invalid-skip')
        break
      case 'write':
        if (!current || !started.has(attempt) || failed.has(attempt) || wrote.has(attempt))
          violations.push('invalid-write')
        wrote.add(attempt)
        writes++
        break
      case 'fail':
        if (!current || !started.has(attempt) || wrote.has(attempt) || failed.has(attempt))
          violations.push('invalid-failure')
        failed.add(attempt)
        break
      case 'stamp':
      case 'stamp-error':
        if (!current || !wrote.has(attempt) || closed || stamped) violations.push('invalid-stamp')
        if (kind === 'stamp') stamped = true
        else unknown.add(attempt)
        break
      case 'receipt':
        // May arrive before the promise settles or after restart. A physical
        // receipt never substitutes for a committed delivery stamp.
        if (!started.has(attempt) || seen.has(attempt) || claimed.get(attempt) !== path)
          violations.push('invalid-receipt')
        seen.add(attempt)
        receipts++
        break
      case 'requeue':
        if (
          owner === undefined ||
          closed ||
          stamped ||
          (!(current && failed.has(owner)) && lostOnCrash !== owner)
        )
          violations.push('invalid-requeue')
        owner = undefined
        break
      case 'report':
      case 'cancel':
        if (closed) violations.push('double-close')
        closed = true
        break
      case 'crash':
        if (owner !== undefined && !closed && !stamped && !failed.has(owner)) {
          lostOnCrash = owner
          unknown.add(owner)
        }
        down = true
        break
      case 'restart':
        if (!down) violations.push('unexpected-restart')
        down = false
        break
    }
  }
  // The trace can end before the acknowledgement. A missing stamp alone
  // does not grant the current runtime permission to retry a live write.
  if (owner !== undefined && !closed && !stamped && wrote.has(owner)) unknown.add(owner)
  return { violations, unknown: [...unknown], writes, receipts, repeatedWrite: writes > 1 }
}

// The optional evidence directory lives outside the checkout. No prompts,
// arguments, environment values, PTY output or credentials go into the trace.
export function saveTrace(name: string, source: 'controlled' | 'pty', events: DeliveryEvent[]) {
  const result = checkDelivery(events)
  saveObservation(name, {
    source,
    events: events.map((e, i) => ({ order: i + 1, ...e })),
    result,
  })
  return result
}

export function saveObservation(name: string, observation: Record<string, unknown>) {
  const dir = process.env.HIVE_DELIVERY_TRACES
  if (dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(observation, null, 2)}\n`, {
      mode: 0o600,
    })
  }
}
