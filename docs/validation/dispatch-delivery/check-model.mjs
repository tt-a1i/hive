// Manual experiment only. All TLC state files and traces go outside Git.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(process.env.HIVE_DELIVERY_TRACES || tmpdir())
mkdirSync(root, { recursive: true, mode: 0o700 })
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java'
assert(process.env.TLA2TOOLS_JAR, 'Set TLA2TOOLS_JAR to the v1.8.0 release jar (see README).')
const jar = resolve(process.env.TLA2TOOLS_JAR)
const sha256 = createHash('sha256').update(readFileSync(jar)).digest('hex')
assert.equal(
  sha256,
  'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7',
  'Expected the pinned tla2tools.jar'
)
const work = mkdtempSync(join(root, 'tlc-'))
console.log(`TLC evidence: ${work}`)
const stage = (name) => copyFileSync(join(source, name), join(work, name))
stage('Dispatch.tla')

const results = []
const check = (config, property, verify) => {
  stage(`${config}.cfg`)
  const args = [
    '-Xmx512m',
    '-XX:+UseParallelGC',
    '-cp',
    jar,
    'tlc2.TLC',
    '-workers',
    '1',
    '-seed',
    '42',
    '-fp',
    '0',
    '-noGenerateSpecTE',
    '-metadir',
    `states-${config}`,
    '-dumpTrace',
    'json',
    `${config}.trace.json`,
    '-config',
    `${config}.cfg`,
    'Dispatch.tla',
  ]
  const start = performance.now()
  const run = spawnSync(java, args, { cwd: work, encoding: 'utf8', timeout: 120000 })
  const elapsedMs = Math.round(performance.now() - start)
  if (run.error) throw run.error
  const log = run.stdout + run.stderr
  writeFileSync(join(work, `${config}.log`), log)
  const stats =
    /^([\d,]+) states generated, ([\d,]+) distinct states found, ([\d,]+) states left on queue/m.exec(
      log
    )
  assert(stats, `${config}: no state counts, inspect ${config}.log`)
  const [generated, distinct, left] = stats.slice(1).map((n) => Number(n.replaceAll(',', '')))
  const version = log.match(/^TLC2 Version (.*)$/m)?.[1]
  const depth = Number(log.match(/complete state graph search is (\d+)/)?.[1])
  assert(version && depth > 1 && distinct > 1, 'No meaningful search')
  let actions = []
  if (verify) {
    const temporal = property === 'RecoveredProgress'
    assert.equal(
      run.status,
      temporal ? 13 : 12,
      `${config}: expected a specific TLC counterexample`
    )
    assert(
      log.includes(
        temporal
          ? `Temporal property ${property} was violated`
          : `Invariant ${property} is violated`
      )
    )
    const trace = JSON.parse(
      readFileSync(join(work, `${config}.trace.json`), 'utf8')
    ).counterexample
    actions = Array.from(
      log.matchAll(/^State \d+: <?(\w+(?:\(\d+\))?)/gm),
      (match) => match[1]
    ).slice(1)
    assert(actions.length > 0)
    verify(trace.state.at(-1)[1], actions)
  } else {
    assert.equal(run.status, 0, `${config}: inspect ${config}.log`)
    assert.match(log, /Model checking completed\. No error has been found/)
    assert.match(log, /Finished checking temporal properties/)
    assert.equal(left, 0)
  }
  const result = property ? `counterexample: ${property}` : 'exhausted'
  results.push({
    config,
    version,
    result,
    exit: run.status,
    generated,
    distinct,
    left,
    depth,
    elapsedMs,
    actions,
  })
  console.log(
    `${config}: ${result}, ${distinct}/${generated} distinct/generated, depth ${depth}, ${elapsedMs}ms`
  )
  if (actions.length) console.log(actions.join(' -> '))
}

// Validate each witness as well as the diagnostic. Syntax errors, timeouts,
// wrong properties and unexpected passes must make the experiment fail.
check('Split', 'PerQueue', (s, a) => {
  assert.equal(s.inRound, 2)
  assert.equal(a.filter((x) => x.startsWith('ReadQueued')).length, 2)
})
check('Current')
check('QueuedOnly')
check('Crash', 'OnceEver', (s, a) => {
  assert(s.writes === 2 && s.runWrites === 1 && s.life === 'restarted')
  assert(a.includes('Crash') && a.includes('ManualStart'))
})
check('Overlap', 'OncePerRun', (s, a) => {
  assert(s.runWrites === 2 && s.life === 'original' && s.inRound === 1)
  assert(a.includes('LiveRecovery') && !a.includes('Crash'))
})
check('EqualTime', 'RecoveredProgress', (s, a) => {
  assert(s.life === 'restarted' && s.status === 'submitted' && !s.stamped && s.writes === 0)
  assert(a.includes('ManualStart') && a.includes('Stuttering'))
})
// Project three witnesses to the ORDER of observations common to both
// domains. The projection cannot prove that a finite run stutters forever,
// nor does it assert a particular interleaving of receipts and confirmations.
function compare(config, name, source) {
  const { events, source: actual } = JSON.parse(readFileSync(join(root, `${name}.json`), 'utf8'))
  assert.equal(actual, source)
  assert.equal(new Set(events.map((e) => e.id)).size, 1)
  const model = results.find((r) => r.config === config).actions.filter((a) => a !== 'Stuttering')
  const observed = []
  for (const [index, e] of events.entries()) {
    assert.equal(e.order, index + 1)
    assert([1, 2].includes(e.attempt))
    assert.equal(e.path, e.attempt === 1 ? 'send' : 'replay')
    if (e.kind === 'receipt' || e.kind === 'stamp') continue
    if (e.kind === 'crash') observed.push('Crash')
    else if (e.kind === 'restart') observed.push('ManualStart')
    else if (e.kind === 'requeue') {
      // ManualStart folds requeue into restart. LiveRecovery also includes
      // its immediate new claim. Both must precede the second write.
      assert.equal(events[index + 1]?.kind, 'claim')
      if (config === 'Overlap') observed.push('LiveRecovery')
    } else if (config === 'Overlap' && e.kind === 'claim' && e.attempt === 2) {
      assert.equal(events[index - 1]?.kind, 'requeue')
    } else {
      assert(['claim', 'begin', 'write'].includes(e.kind))
      observed.push(`${e.kind[0].toUpperCase()}${e.kind.slice(1)}(${e.attempt})`)
    }
  }
  assert.deepEqual(observed, model, config)
  const attempts = (kind) => events.filter((e) => e.kind === kind).map((e) => e.attempt)
  assert.deepEqual(attempts('receipt'), config === 'Crash' ? [1, 2] : [])
  assert.deepEqual(attempts('stamp'), config === 'Crash' ? [2] : config === 'Overlap' ? [1] : [])
  console.log(`${config}: projected steps agree with ${name}.json (${source})`)
}
// The HTTP case uses production wiring. We can compare the ordered SQL
// projection and the count of received envelopes, not JS callback times.
function compareHttp() {
  const { actions } = results.find((r) => r.config === 'Overlap')
  const changes = actions.flatMap((action) => {
    if (action.startsWith('Claim')) return ['submitted']
    return action === 'LiveRecovery' ? ['queued', 'submitted'] : []
  })
  const writes = actions.filter((a) => a.startsWith('Write')).length
  for (const name of ['http-1', 'http-2', 'http-2-plain', 'http-auto']) {
    const row = JSON.parse(readFileSync(join(root, `${name}.json`), 'utf8'))
    assert.equal(row.source, 'http-pty')
    assert.equal(row.runs, 1)
    assert.equal(row.fenceReceipts, 1)
    assert.equal(row.older, row.ageMs > 0)
    assert.equal(row.auto, name === 'http-auto')
    assert.equal(row.starts, name.startsWith('http-2') ? 2 : 1)
    if (!row.auto) assert(row.older)
    const overlapping = row.older && (row.starts === 2 || row.auto)
    assert.equal(row.copies, overlapping ? writes : 1)
    if (name !== 'http-2-plain') {
      const transitions = overlapping ? changes : ['submitted']
      assert.deepEqual(row.transitions, [...transitions, 'stamp'])
    }
  }
  console.log('Overlap: HTTP/PTY receipts, observed SQL transitions and controls agree')
}
if (process.argv.includes('--compare')) {
  assert(process.env.HIVE_DELIVERY_TRACES, 'Pass the trace directory of a fresh experiment run')
  compare('Crash', 'crash-write', 'pty')
  compare('Overlap', 'overlap-witness', 'controlled')
  compare('EqualTime', 'equal-time', 'controlled')
  compareHttp()
}
writeFileSync(join(work, 'summary.json'), `${JSON.stringify({ sha256, results }, null, 2)}\n`)
