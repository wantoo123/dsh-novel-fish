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
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.1')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.ok(manifest.files.includes('lib/client.js'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-primitives'))
  assert.ok((await read('cordis.patch.yml')).includes(`name: '${manifest.name}'`))
  assert.ok((await read('src/client.js')).includes(`const MODULE_ID = '${manifest.name}'`))
  assert.ok((await read('lib/client.js')).includes(manifest.name))
  for (const path of ['./index.js', './lib/client.js', './assets/icon.svg', './locale/en.json', './locale/zh.json']) {
    await access(new URL(path, root))
  }
})

test('host compatibility covers 0.3.0-rc.1 and later 0.3.x releases only', async () => {
  const { engines } = JSON.parse(await read('package.json'))
  // DSH preflight evaluates prereleases explicitly, unlike npm's default semver rules.
  // The lower bound is exactly the release this build is verified against; 0.3.0's
  // earlier prereleases sort below it and are refused, while 0.3.0 and later 0.3.x pass.
  for (const version of ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.9', '0.3.0', '0.3.1', '0.3.12']) {
    assert.equal(semver.satisfies(version, engines.dsh, { includePrerelease: true }), true, version)
  }
  for (const version of ['0.2.1-rc.2', '0.2.2', '0.2.3-alpha.4', '0.3.0-alpha.1', '0.3.0-rc.0', '0.4.0', '0.4.0-rc.1', '1.0.0']) {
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
