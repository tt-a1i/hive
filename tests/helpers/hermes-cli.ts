import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inboxReaderCommonJsSource } from './inbox.js'

export const writeSlowHermesCli = (binDir: string, promptDelayMs = 350) => {
  mkdirSync(binDir, { recursive: true })
  const scriptPath = join(binDir, 'fake-hermes.js')
  writeFileSync(
    scriptPath,
    String.raw`${inboxReaderCommonJsSource}
process.stdin.setEncoding('utf8')
if (process.stdin.isTTY && process.stdin.setRawMode) process.stdin.setRawMode(true)
const PASTE_END = '\u001b[201~'
let buffer = ''
let pasted = false
process.stdout.write('Hermes booting before prompt readiness\n')
setTimeout(() => process.stdout.write('Welcome to Hermes Agent! Type your message or /help for commands.\n❯ '), ${promptDelayMs})
process.stdin.on('data', (chunk) => {
  buffer = expandReceivedInbox(buffer + chunk)
  process.stdout.write('IN:' + chunk)
  // Submit and the following paste can arrive in the same read.
  while (buffer.length) {
    if (!pasted) {
      const end = process.platform === 'win32' && !buffer.includes(PASTE_END)
        ? '</hive-message>' : PASTE_END
      const index = buffer.indexOf(end)
      if (index < 0) break
      const frame = buffer.slice(0, index + end.length)
      buffer = buffer.slice(frame.length)
      const kind = frame.match(/<hive-message kind="([^"]+)"/)?.[1] || 'unknown'
      const dispatch = frame.match(/dispatch_id: ([^\s|<]+)/)?.[1]
      process.stdout.write('\nKIND:' + kind + (dispatch ? ':' + dispatch : '') + '\n❯ ')
      pasted = true
    }
    const submit = buffer.match(/^[\r\n]+/)
    if (!submit) break
    process.stdout.write('\nSUBMITTED\n❯ ')
    buffer = buffer.slice(submit[0].length)
    pasted = false
  }
})
process.stdin.resume()
`
  )
  const unixCli = join(binDir, 'hermes')
  writeFileSync(unixCli, `#!/usr/bin/env sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`)
  chmodSync(unixCli, 0o755)
  const winCli = join(binDir, 'hermes.cmd')
  writeFileSync(winCli, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
  return scriptPath
}
