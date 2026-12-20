import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const flags = [
  '--testTimeout=60000',
  '--hookTimeout=60000',
  '--exclude=tests/integration/package-tarball.test.ts',
]
// These scripts are invoked as subprocesses, so import-graph selection cannot find their tests.
const replyProbe = 'tests/cli/team-event-guidance.test.ts'
const scriptTests = {
  'scripts/check-collaboration-event-guidance.ts': [replyProbe],
  'scripts/ci-plan.mjs': ['tests/unit/ci-plan.test.ts'],
  'scripts/run-tests.mjs': [
    'tests/unit/ci-plan.test.ts',
    'tests/unit/test-execution-policy.test.ts',
  ],
  'scripts/ci-result.mjs': ['tests/unit/ci-plan.test.ts'],
  'scripts/check-doc-links.mjs': ['tests/unit/check-doc-links.test.ts'],
  'scripts/check-engineering.mjs': ['tests/unit/check-engineering.test.ts'],
  'scripts/prepare-build-artifacts.mjs': ['tests/unit/prepare-build-artifacts.test.js'],
  // Executed directly by the build or platform installation jobs.
  'scripts/clean-build.mjs': [],
  'scripts/pack-smoke.mjs': [],
}

export function createPlan({ files, forced = false, exists, oldPackageInput, newPackageInput }) {
  const docs = (file) =>
    /^(?:README(?:\.(?:en|zh))?|CHANGELOG|AGENTS|CLAUDE|CONTEXT|CONTRIBUTING|TRADEMARK|SECURITY)\.md$/u.test(
      file
    ) ||
    /^(?:docs\/.+\.(?:md|json)|\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml|\.codex\/agents\/[^/]+\.toml|LICENSE(?:\.BSL)?|NOTICE)$/u.test(
      file
    )
  // Gateway is separately deployed and tested by Gateway Deploy; don't install the desktop app.
  const relevant = files.filter((file) => !docs(file) && !file.startsWith('gateway/'))
  let full = forced
  let native = forced
  for (const file of relevant) {
    if ((file.startsWith('src/') || file.startsWith('web/src/')) && !exists(file)) full = true
    if (file.startsWith('scripts/') && !Object.hasOwn(scriptTests, file)) full = true
    if (file === '.github/workflows/ci.yml' || file.startsWith('tests/setup/')) full = true
    if (file === 'package.json') {
      const oldPackage = structuredClone(oldPackageInput)
      const newPackage = structuredClone(newPackageInput)
      delete oldPackage.version
      delete newPackage.version
      if (JSON.stringify(oldPackage) !== JSON.stringify(newPackage)) full = native = true
    } else if (
      /^(pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|tsconfig[^/]*|vitest\.config\.)/u.test(file)
    ) {
      full = native = true
    } else if (
      /^src\/(shared\/|cli\/team|server\/(sqlite|runtime-|agent-|dispatch-|workflow-|remote-|team-(authz|operations)|report-outbox|message-|routes-(workflow|remote)))/u.test(
        file
      )
    ) {
      full = true
    }
    if (
      /^(scripts\/|\.github\/|src\/cli\/|src\/server\/(agent-|pty-|windows-|platform-|workspace-shell|session-capture|update-|package-version))/u.test(
        file
      )
    )
      native = true
    if (
      !/^(src\/|web\/|tests\/|scripts\/|\.github\/|assets\/|package\.json$|pnpm-|\.npmrc$|tsconfig|vitest\.config\.|biome\.json|\.gitignore$)/u.test(
        file
      )
    ) {
      // Unclassified build/runtime inputs must never silently lose coverage.
      full = native = true
    }
  }
  const inputs = relevant.filter(
    (file) => /^(src\/|web\/src\/|tests\/)/u.test(file) && exists(file)
  )
  for (const file of relevant) inputs.push(...(scriptTests[file] ?? []))
  if (relevant.includes('package.json') || relevant.includes('web/src/whats-new/changelog.ts')) {
    inputs.push('tests/unit/whats-new-select.test.ts')
  }
  // Team routes and helpers use related tests plus real HTTP contract and authorization coverage.
  // Shared dispatch operations and authorization remain full-suite boundaries above.
  if (relevant.some((file) => /^src\/server\/(team-|routes-team)/u.test(file))) {
    inputs.push('tests/server/team-send-contract.test.ts', 'tests/server/team-api-authz.test.ts')
  }
  if (
    relevant.some(
      (file) => file === 'tests/helpers/inbox.ts' || /^src\/server\/routes-team/u.test(file)
    )
  ) {
    inputs.push(replyProbe)
  }
  if (inputs.some((file) => file.startsWith('src/'))) {
    // CLI subprocess imports are invisible to Vitest's dependency graph.
    inputs.push('tests/cli/team-cli.test.ts', 'tests/server/runtime-rehydration.test.ts')
  }
  return {
    code: forced || relevant.length > 0,
    gateway_policy:
      !forced &&
      relevant.length === 0 &&
      files.some((file) => /^gateway\/src\/.*\.[cm]?[jt]sx?$/u.test(file)),
    full,
    native: native || full,
    extended: forced,
    legacy:
      full ||
      inputs.some((file) => file.startsWith('src/')) ||
      relevant.includes('tests/unit/sqlite.test.ts'),
    tests: full || inputs.length > 0,
    shards: full ? [1, 2, 3, 4] : [1],
    inputs: [...new Set(inputs)],
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === '--run') {
    const inputs = JSON.parse(process.env.CI_TEST_INPUTS ?? '[]')
    if (!Array.isArray(inputs) || !inputs.every((input) => typeof input === 'string')) {
      throw new TypeError('CI_TEST_INPUTS must be an array of file paths')
    }
    const full = process.env.CI_FULL === 'true'
    const shard = process.env.CI_TEST_SHARD
    if (shard) {
      const match = /^(\d+)\/(\d+)$/u.exec(shard)
      const index = Number(match?.[1])
      const total = Number(match?.[2])
      if (!full || !Number.isSafeInteger(total) || index < 1 || index > total) {
        throw new Error('CI_TEST_SHARD must select a valid partition of the full suite')
      }
    }
    if (full || inputs.length) {
      const direct = inputs.every((file) => /\.test\.[jt]sx?$/u.test(file))
      const args = full
        ? [...flags, ...(shard ? [`--shard=${shard}`] : [])]
        : [...(direct ? [] : ['--related']), ...inputs, ...flags]
      const result = spawnSync(process.execPath, ['scripts/run-tests.mjs', ...args], {
        stdio: 'inherit',
      })
      if (result.error) throw result.error
      process.exitCode = result.status ?? 1
    } else {
      console.log('No backend/test changes: static checks and build cover this change.')
    }
  } else {
    const forced = process.env.CI_FULL === 'true'
    const base = process.env.CI_BASE_SHA
    if (!forced && !/^[a-f0-9]{40}$/u.test(base ?? '')) {
      throw new Error('CI_BASE_SHA must identify the checked-out PR base commit')
    }
    const files = forced
      ? []
      : execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'], {
          encoding: 'utf8',
        })
          .split('\0')
          .filter(Boolean)
    const packageChanged = files.includes('package.json')
    const plan = createPlan({
      files,
      forced,
      exists: existsSync,
      oldPackageInput:
        packageChanged && !forced
          ? JSON.parse(execFileSync('git', ['show', `${base}:package.json`], { encoding: 'utf8' }))
          : undefined,
      newPackageInput:
        packageChanged && !forced ? JSON.parse(readFileSync('package.json', 'utf8')) : undefined,
    })
    console.log(JSON.stringify({ ...plan, changed: files }, null, 2))
    if (process.env.GITHUB_OUTPUT) {
      for (const [key, value] of Object.entries(plan)) {
        appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${JSON.stringify(value)}\n`)
      }
    }
  }
}
