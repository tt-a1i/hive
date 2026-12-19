import { expect, test } from 'vitest'
import { checkDelivery, type DeliveryEvent } from '../helpers/dispatch-experiment/trace.js'

const events = (...steps: DeliveryEvent['kind'][]): DeliveryEvent[] =>
  steps.map((kind) => ({
    kind,
    id: 'one',
    attempt: 1,
    path: 'send',
  }))
const next = (...steps: DeliveryEvent['kind'][]): DeliveryEvent[] =>
  events(...steps).map((e) => ({ ...e, attempt: 2, path: 'replay' }))

test('a requeue authorizes a new claim, not a second claim in the same round', () => {
  expect(checkDelivery([...events('claim'), ...next('claim')]).violations).toContain(
    'claim-without-queue'
  )
  expect(
    checkDelivery([
      ...events('claim', 'begin', 'fail', 'requeue'),
      ...next('claim', 'begin', 'write', 'stamp'),
    ])
  ).toMatchObject({ writes: 1, violations: [], unknown: [], receipts: 0 })
})
test('terminal states cannot be undone, and only in-flight writes can finish after cancellation', () => {
  for (const close of ['cancel', 'report'] as const) {
    expect(checkDelivery(events('claim', 'begin', close, 'write')).violations).toEqual([])
    expect(checkDelivery(events('claim', close, 'begin')).violations).toContain('invalid-begin')
    expect(checkDelivery(events('claim', close, 'requeue')).violations).toContain('invalid-requeue')
    expect(checkDelivery(events('claim', close, 'stamp')).violations).toContain('invalid-stamp')
  }
})
test('a missing confirmation stays unknown and a later receipt cannot erase an earlier one', () => {
  const first = events('claim', 'begin', 'write', 'receipt', 'crash')
  const second = next('restart', 'requeue', 'claim', 'begin', 'write', 'stamp', 'receipt')
  expect(checkDelivery([...first, ...second])).toMatchObject({
    unknown: [1],
    writes: 2,
    receipts: 2,
    violations: [],
    repeatedWrite: true,
  })
  expect(checkDelivery(events('claim', 'begin', 'crash'))).toMatchObject({
    writes: 0,
    unknown: [1],
  })
})
test('mismatched identities and stale completions cannot confirm the current attempt', () => {
  const retry = [...events('claim', 'begin', 'fail', 'requeue'), ...next('claim', 'begin', 'write')]
  expect(checkDelivery([...retry, ...events('stamp')]).violations).toContain('invalid-stamp')
  expect(checkDelivery([...retry, ...events('requeue')]).violations).toContain('invalid-requeue')
  expect(
    checkDelivery([...events('claim'), { kind: 'begin', attempt: 1, path: 'send', id: 'two' }])
      .violations
  ).toContain('wrong-dispatch')
  expect(checkDelivery(events('claim', 'begin', 'write', 'write')).violations).toContain(
    'invalid-write'
  )
})

test('requeue requires a failure or a lost acknowledgement, even with the same attempt id', () => {
  expect(checkDelivery(events('claim', 'begin', 'requeue')).violations).toContain('invalid-requeue')
  expect(checkDelivery(events('claim', 'begin', 'write', 'requeue')).violations).toContain(
    'invalid-requeue'
  )
  expect(checkDelivery(events('claim', 'begin', 'fail', 'requeue')).violations).toEqual([])
  expect(
    checkDelivery(events('claim', 'begin', 'write', 'stamp-error', 'requeue')).violations
  ).toContain('invalid-requeue')
  expect(checkDelivery(events('claim', 'begin', 'write')).unknown).toEqual([1])
  expect(checkDelivery(events('claim', 'begin', 'write', 'stamp')).unknown).toEqual([])
})

test('recording the same receipt twice cannot pass as two independent attempts', () => {
  const t = checkDelivery(events('claim', 'begin', 'receipt', 'write', 'stamp', 'receipt'))
  expect(t.receipts).toBe(2)
  expect(t.violations).toContain('invalid-receipt')
})
