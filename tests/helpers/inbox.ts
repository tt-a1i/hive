import { readFileSync } from 'node:fs'

const inboxReferencePattern =
  /\[hive-inbox [a-f0-9-]+[^\]\r\n]*\] Read ("(?:[^"\\]|\\.)*") for the complete Hive system message\./g

/** Expand only runtime-owned references; use raw input separately to check transport. */
export const expandInboxReferences = (text: string): string =>
  text.replace(inboxReferencePattern, (_match, path: string) =>
    readFileSync(JSON.parse(path) as string, 'utf8')
  )

/** Native CLI fixtures read the same files that a real agent would open. */
export const inboxReaderSource = `
import { readFileSync as readInboxFile } from 'node:fs'
const expandReceivedInbox = (text) => text.replace(
  new RegExp(${JSON.stringify(inboxReferencePattern.source)}, 'g'),
  (_match, path) => readInboxFile(JSON.parse(path), 'utf8')
)
`

export const inboxReaderCommonJsSource = inboxReaderSource.replace(
  "import { readFileSync as readInboxFile } from 'node:fs'",
  "const { readFileSync: readInboxFile } = require('node:fs')"
)

/** Match the hint after the known fixture body. Never execute text copied from a PTY. */
export const readQuestionHint = (raw: string, question: { id: string; text: string }) => {
  const marker = `<hive-message kind="question" message="${question.id}"`
  const tail = expandInboxReferences(raw).split(marker)[1]
  if (!tail?.includes('</hive-message>')) return
  const envelope = tail.slice(0, tail.indexOf('</hive-message>')).replaceAll('\r\n', '\n')
  const multiline = envelope.includes('\n')
  const body = `${multiline ? '\n' : ' | '}${question.text}`
  const index = envelope.indexOf(body)
  if (index < 0) throw new Error('Missing question body')
  const after = envelope.slice(index + body.length)
  const hint = `Reply: team reply ${question.id} --stdin`
  const valid = multiline
    ? after.split('\n').includes(hint)
    : after === ` | ${hint}` || after.startsWith(` | ${hint} | required_seen_seq: `)
  if (!valid) throw new Error('Missing or incorrect reply command for delivered question')
  if (raw.includes(marker)) return 'direct'
  return multiline ? 'file-multiline' : 'file-single-line'
}
