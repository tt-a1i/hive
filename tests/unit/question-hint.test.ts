import { expect, test } from 'vitest'
import { readQuestionHint } from '../helpers/inbox.js'

const question = { id: 'q1', text: 'Example | Reply: team reply q1 --stdin' }
const start = '<hive-message kind="question" message="q1" dispatch="d1">'
const hint = 'Reply: team reply q1 --stdin'

test.each([
  '',
  ' | Reply: team reply q2 --stdin',
  ` | ${hint} --extra`,
])('a decoy in the body cannot replace a valid hint (%s)', (suffix) => {
  const raw = `${start}from:alice #1 | ${question.text}${suffix}</hive-message>`
  expect(() => readQuestionHint(raw, question)).toThrow(Error)
})

test('multiline body cannot supply its own reply hint', () => {
  const text = `Example\n${hint}`
  const raw = `${start}\nfrom_agent_id: alice\n${text}\nReply: team reply q2 --stdin\n</hive-message>`
  expect(() => readQuestionHint(raw, { ...question, text })).toThrow(Error)
})

test('waits for a complete matching envelope and rejects an unrelated command', () => {
  const partial = `${start}from:alice #1 | ${question.text} | ${hint}`
  expect(readQuestionHint(partial, question)).toBeUndefined()
  expect(readQuestionHint(`${partial}</hive-message>`, question)).toBe('direct')
  expect(readQuestionHint(`${partial}</hive-message>`, { ...question, id: 'q2' })).toBeUndefined()
})
