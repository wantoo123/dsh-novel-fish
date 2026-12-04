import test from 'node:test'
import assert from 'node:assert/strict'
import semver from 'semver'
import { readFile, access } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')

test('package identity matches the Host patch and browser module', async () => {
  const manifest = JSON.parse(await read('package.json'))
  assert.equal(manifest.name, 'dsh-novel-fish')
  assert.equal(manifest.private, true)
  assert.equal(manifest.engines.dsh, '>=0.2.1-rc.2 <0.3.0-0')
  assert.ok((await read('cordis.patch.yml')).includes(`name: '${manifest.name}'`))
  assert.ok((await read('src/client.js')).includes(`const MODULE_ID = '${manifest.name}'`))
  assert.ok((await read('lib/client.js')).includes(manifest.name))
  for (const path of ['./index.js', './lib/client.js', './assets/icon.svg', './locale/en.json', './locale/zh.json']) {
    await access(new URL(path, root))
  }
})

test('host compatibility covers the whole 0.2.x line but not earlier work or 0.3', async () => {
  const { engines } = JSON.parse(await read('package.json'))
  // DSH preflight evaluates prereleases explicitly, unlike npm's default semver rules.
  // A ceiling of the form `<=0.2.2-alpha.2` sorts below `0.2.2-rc.1`; `<0.3.0-0`
  // keeps every 0.2.x prerelease admissible and still rejects 0.3.0's own prereleases.
  for (const version of [
    '0.2.1-rc.2',
    '0.2.1-rc.3',
    '0.2.1-rc.4',
    '0.2.1-rc.5',
    '0.2.2-alpha.2',
    '0.2.2-alpha.3',
    '0.2.2-rc.1',
    '0.2.2',
  ]) {
    assert.equal(semver.satisfies(version, engines.dsh, { includePrerelease: true }), true, version)
  }
  for (const version of ['0.2.0', '0.2.1-alpha.5', '0.2.1-rc.1', '0.3.0-rc.1', '0.3.0', '1.0.0']) {
    assert.equal(semver.satisfies(version, engines.dsh, { includePrerelease: true }), false, version)
  }
})

test('notices include JSZip prebundled libraries and the zlib copyright', async () => {
  const notices = await read('THIRD-PARTY-NOTICES.txt')
  for (const name of ['pako@1.0.11', 'lie@3.3.0', 'immediate@3.0.6', 'setimmediate@1.0.5', 'crc-32@1.2.2', 'Jean-loup Gailly and Mark Adler']) {
    assert.ok(notices.includes(name), `Missing third-party notice: ${name}`)
  }
})

test('README local links resolve and the bundle contains no personal absolute path', async () => {
  const readme = await read('README.md')
  assert.doesNotMatch(readme, /\/Users\/[^/\s]+\/|C:\\Users\\[^\\\s]+\\/u)
  for (const match of readme.matchAll(/\]\(([^)]+)\)/gu)) {
    const path = match[1].replace(/^<|>$/gu, '').split('#')[0]
    if (!path || /^[a-z]+:/iu.test(path)) continue
    await access(new URL(path, root))
  }
})
