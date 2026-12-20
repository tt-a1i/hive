import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'

const script = resolve('scripts/check-doc-links.mjs')

test('published guides can link to an unpackaged file on GitHub but not by relative path', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'hive-pack-links-'))
  const check = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({ name: 'links-fixture', version: '1.0.0', files: ['CHANGELOG.md'] })
    )
    mkdirSync(join(cwd, 'docs'))
    writeFileSync(join(cwd, 'docs/release.md'), '# Upgrading')
    writeFileSync(join(cwd, 'CONTRIBUTING.md'), '[guide](docs/release.md)')
    writeFileSync(join(cwd, 'README.md'), '[history](CHANGELOG.md)')
    const changelog = join(cwd, 'CHANGELOG.md')
    writeFileSync(changelog, '[upgrade](docs/release.md#upgrading)')
    execFileSync('git', ['add', '-f', '.'], { cwd })
    const broken = check()
    expect(broken.status).toBe(1)
    expect(broken.stderr).toContain('CHANGELOG.md:1 missing package target docs/release.md')
    writeFileSync(
      changelog,
      '[upgrade](https://github.com/tt-a1i/hive/blob/main/docs/release.md#upgrading)'
    )
    const fixed = check()
    expect(fixed.status, fixed.stderr).toBe(0)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('checks repository links in tracked guides and issue forms, even when the target alone disappears', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'hive-doc-links-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd })
  const check = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  try {
    git('init', '-q')
    mkdirSync(join(cwd, 'docs'))
    mkdirSync(join(cwd, '.github/ISSUE_TEMPLATE'), { recursive: true })
    writeFileSync(
      join(cwd, 'README.md'),
      [
        '[guide](docs/Guide%20A.md#intro)',
        '[index](docs/)',
        '![image](image.png)',
        '[web](https://example.invalid/ignore) [anchor](#here)',
        '`[sample](missing.md)`',
        '```md',
        '[sample](missing.md)',
        '```',
      ].join('\n')
    )
    writeFileSync(join(cwd, 'image.png'), 'fixture')
    writeFileSync(join(cwd, 'docs/Guide A.md'), '[home](../README.md)')
    const form = join(cwd, '.github/ISSUE_TEMPLATE/bug.yml')
    writeFileSync(
      form,
      'body: "[guide](https://github.com/tt-a1i/hive/blob/main/docs/Guide%20A.md)"'
    )
    git('add', '-f', '.')
    const valid = check()
    expect(valid.status, valid.stderr).toBe(0)
    expect(valid.stdout).toContain('5 repository links')

    git('rm', '-q', '--cached', 'docs/Guide A.md')
    const untracked = check()
    expect(untracked.status).toBe(1)
    expect(untracked.stderr).toContain('README.md:1')
    expect(untracked.stderr).toContain('.github/ISSUE_TEMPLATE/bug.yml:1')
    expect(untracked.stderr).not.toContain('missing.md')

    git('add', '-f', 'docs/Guide A.md')
    rmSync(join(cwd, 'image.png'))
    writeFileSync(form, 'body: "[missing](../SECURITY.md) [bad](bad%2.md)"')
    const broken = check()
    expect(broken.status).toBe(1)
    expect(broken.stderr).toContain('README.md:3')
    expect(broken.stderr).toContain('.github/ISSUE_TEMPLATE/bug.yml:1')
    expect(broken.stderr).toContain('../SECURITY.md')
    expect(broken.stderr).toContain('bad%2.md')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
