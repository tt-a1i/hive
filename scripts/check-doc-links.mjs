import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

// A fresh checkout must contain each target, including its exact spelling.
// Never follow a Markdown link onto the network or outside the Git file list.
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter((file) => file && existsSync(file))
function includeDirectories(paths) {
  const targets = new Set(paths)
  for (const file of paths) {
    let dir = posix.dirname(file)
    while (!targets.has(dir)) {
      targets.add(dir)
      dir = posix.dirname(dir)
    }
  }
  return targets
}
const targets = includeDirectories(files)

// Use npm's own file selection, without an install, build or lifecycle scripts.
function packageFiles() {
  const args = ['pack', '--dry-run', '--offline', '--ignore-scripts', '--json']
  const output = execFileSync(
    process.platform === 'win32' ? 'cmd.exe' : 'npm',
    process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...args] : args,
    { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
  )
  return JSON.parse(output)[0].files.map((file) => file.path)
}
const packed = includeDirectories(targets.has('package.json') ? packageFiles() : [])

const documents = files.filter(
  (file) =>
    !file.startsWith('vendor/') &&
    (file.endsWith('.md') || /^\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml$/u.test(file)) &&
    lstatSync(file).isFile()
)
let links = 0
for (const file of documents) {
  let fence
  const lines = readFileSync(file, 'utf8').split('\n')
  for (const [index, line] of lines.entries()) {
    const marker = line.trimStart().match(/^(?:`{3,}|~{3,})/u)?.[0]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = undefined
      continue
    }
    if (fence) continue
    // Inline Markdown links and images, excluding literal examples in code.
    const prose = line.replace(/(`+).*?\1/gu, '')
    for (const [, url] of prose.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/gu)) {
      const local = url.replace(/^https:\/\/github\.com\/tt-a1i\/hive\/(?:blob|tree)\/main\//u, '/')
      const path = local.split(/[?#]/u)[0]
      if (!path || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(path)) continue
      links++
      const resolved = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(file), path)
      let target
      try {
        target = posix.normalize(decodeURIComponent(resolved)).replace(/\/$/u, '')
      } catch (error) {
        if (!(error instanceof URIError)) throw error
      }
      if (!targets.has(target)) {
        console.error(`${file}:${index + 1} missing repository target ${url}`)
        process.exitCode = 1
      } else if (local === url && packed.has(file) && !packed.has(target)) {
        console.error(`${file}:${index + 1} missing package target ${url}`)
        process.exitCode = 1
      }
    }
  }
}
console.log(`Checked ${links} repository links in ${documents.length} documents.`)
