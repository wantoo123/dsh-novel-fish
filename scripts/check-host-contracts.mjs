#!/usr/bin/env node
// Read-only, offline probe of an installed DSH build. No server or user profile.
// Usage: node scripts/check-host-contracts.mjs /absolute/path/to/@deepseek-ai/dsh
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { JSDOM, VirtualConsole } from 'jsdom'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

const project = fileURLToPath(new URL('../', import.meta.url))
const host = process.argv[2] ?? process.env.HOST_ROOT
const report = { hostVersion: null, checks: [], claims: null,
  claimsMeaning: 'Observed book progress after an untrusted click, not claimPassage invocation count.', limitations: [
  'JSDOM, not a browser: no layout, animation, focus or trusted-user-event proof.',
  'The shell and Client packages are executed by this probe\'s own module runtime; the real boot, transport and page composition are not started.',
  'Identity ancestors and slot declarations are checked statically; the renderer, theme and responsive context are small facades supplied here.',
  'Only the reasoning row and the plugin settings row are rendered; tool rows are statically checked.',
  'Plugin is built in memory from current src/client.js; lib/client.js freshness is not checked.',
  'Only the supplied installation is tested; this is not proof for other or future versions.',
] }
const check = (name, detail) => report.checks.push({ name, detail })
const read = path => readFile(path, 'utf8')
const quote = '["\'`]'
const slotDeclaration = (name, kind, scope) =>
  new RegExp(`${quote}${name}${quote}\\s*:\\s*\\{\\s*kind\\s*:\\s*${quote}${kind}${quote}\\s*,\\s*scope\\s*:\\s*${quote}${scope}${quote}`, 'u')
let dom
try {
  assert.ok(host && isAbsolute(host), 'Pass an absolute DSH installation path (or HOST_ROOT).')
  report.hostVersion = JSON.parse(await read(join(host, 'package.json'))).version
  // Global installs nest the client packages under the dsh package, while a plain
  // `npm install @deepseek-ai/dsh` hoists them next to it. Accept both layouts.
  const siblingScope = dirname(host)
  const packageDir = name => {
    const nested = join(host, 'node_modules/@deepseek-ai', `dsh-${name}`)
    return existsSync(nested) ? nested : join(siblingScope, `dsh-${name}`)
  }
  // Package names keep their `client-` segment: dsh-client-ui-chat, dsh-client-locale.
  const client = name => read(join(packageDir(name), 'lib/client.js'))
  const [chat, tool, conversation, manager, primitives, locale] = await Promise.all([
    client('client-ui-chat'), client('client-ui-tool'), client('client-ui-conversation'), client('client-ui-plugin-manager'),
    client('client-ui-primitives'), client('client-locale'),
  ])
  // The adapter rewrites the native disclosure title and, while collapsed, its summary.
  for (const [source, markers] of [[chat, ['data-chat-node-key', 'data-chat-flow-kind', 'data-shimmer-decoration']],
    [tool, ['data-chat-call-id', 'data-tool', 'data-variant', 'data-sample']],
    [conversation, ['data-conversation-session']],
    [primitives, ['data-disclosure-row', 'data-shimmer-text']]]) {
    for (const marker of markers) assert.ok(source.includes(`\`${marker}\``) || source.includes(`"${marker}"`), `Missing host DOM marker: ${marker}`)
  }
  for (const [name, source, kind, scope] of [
    ['plugins.bundle.config', manager, 'keyed', 'root'],
    ['conversation.chat.reasoning.body', chat, 'single', 'session'],
  ]) {
    assert.match(source, slotDeclaration(name, kind, scope), `Slot ${name} is no longer declared as ${kind}/${scope}`)
  }
  assert.match(chat, /registerFactory\(\{\s*name:\s*`conversation\.chat\.reasoning\.content`/u,
    'conversation.chat.reasoning.content is no longer a registered Factory')
  assert.match(manager, /renderSlot\(`plugins\.bundle\.config`,\s*\{\s*view:\s*`page`\s*\},\s*\{\s*entryKey:\s*pkg\.name\s*\}\)/u,
    'The plugin detail page no longer renders plugins.bundle.config keyed by package name')
  assert.match(locale, /register\(/u, 'The Client locale service no longer exposes register')
  check('static host markers and bundle-config seat', 'chat/tool/conversation/primitives markers; reasoning body single/session; factory content; page config keyed by package name')

  // Client modules are separate packages. The static table below the shell app is
  // what resolves cordis/zod/client-store; everything else is loaded from packages.
  const assets = join(packageDir('web-frontend'), 'dist/assets')
  const candidates = (await readdir(assets)).filter(name => /^index-.*\.js$/u.test(name))
  let entry, frontend, staticTable
  for (const candidate of candidates) {
    const source = await read(join(assets, candidate))
    const match = source.match(new RegExp(`function\\s+([\\w$]+)\\(\\)\\s*\\{\\s*return Object\\.values\\(\\{\\s*${quote}@deepseek-ai/cordis${quote}:`, 'u'))
    if (match) { entry = join(assets, candidate); frontend = source; staticTable = match[1]; break }
  }
  assert.ok(staticTable, 'Cannot locate the shipped web static-module table; probe needs an update')
  // Disable only the final application boot block, never component/module code.
  const boot = /try\s*\{\s*const\s+[\w$]+\s*=\s*document\.getElementById\("root"\)/u
  assert.ok(boot.test(frontend), 'Cannot isolate web application boot; refusing to execute shell')
  frontend = frontend.replace(boot, match => `if (false) ${match}`)
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => errors.push(error.message))
  dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://host-contract.invalid/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole,
  })
  Object.assign(dom.window, {
    TextEncoder, TextDecoder, URL, Blob, setImmediate, clearImmediate,
    indexedDB: new IDBFactory(), IDBKeyRange,
    fetch: () => { throw new Error('Network is forbidden in host-contract probe') },
    console: { ...console, error: error => { if (error?.message !== 'web app: missing #root') errors.push(String(error)) } },
  })
  const context = dom.getInternalVMContext()
  const shell = await build({ stdin: {
    contents: `${frontend}\nglobalThis.__hostStaticModules = ${staticTable}();`, resolveDir: dirname(entry), sourcefile: entry,
  }, bundle: true, write: false, format: 'iife', logLevel: 'silent' })
  vm.runInContext(shell.outputFiles[0].text, context, { filename: entry, timeout: 30000 })
  const staticModules = new Map(dom.window.__hostStaticModules.map(module => [module.id, module.factory()]))

  // Minimal Client module runtime: package entries, local chunks and provided ids.
  const roots = new Map(), chunks = new Map(), provided = new Map(), instances = new Map(), chunkInstances = new Map()
  let pluginModule
  dom.window.__ModuleLoader__ = { load(module) {
    if (module.id === 'dsh-novel-fish') { pluginModule = module; return }
    if (module.chunk !== undefined) chunks.set(`${module.id}\u0000${module.chunk}`, module.factory)
    else roots.set(module.id, module)
    for (const [spec, factory] of Object.entries(module.provides ?? {})) provided.set(spec, { id: module.id, factory })
  } }
  const requirer = id => {
    const require = spec => {
      if (spec.startsWith('./')) {
        const key = `${id}\u0000${spec.slice(2)}`
        assert.ok(chunks.has(key), `Missing Client chunk ${spec} of ${id}`)
        if (!chunkInstances.has(key)) chunkInstances.set(key, chunks.get(key)(requirer(id)))
        return chunkInstances.get(key)
      }
      // `<package>/client` names the package's entry, but provided ids such as
      // `react-dom/client` are exact matches and must win over that normalization.
      for (const key of [spec, spec.endsWith('/client') ? spec.slice(0, -'/client'.length) : spec]) {
        if (instances.has(key)) return instances.get(key)
        const staticModule = staticModules.get(key)
        if (staticModule) return staticModule
        const provider = provided.get(key)
        if (provider) { const value = provider.factory(requirer(provider.id)); instances.set(key, value); return value }
        const root = roots.get(key)
        if (root) { const value = root.factory(requirer(key)); instances.set(key, value); return value }
      }
      throw new Error(`Unexpected host import: ${spec}`)
    }
    require.async = spec => Promise.resolve().then(() => require(spec))
    require.asset = path => `http://host-contract.invalid/assets/${path}` // CSS only; never fetched
    return require
  }
  const loadPackage = async name => {
    const directory = join(packageDir(name), 'lib')
    for (const file of (await readdir(directory)).filter(file => file.endsWith('.js'))) {
      const source = await read(join(directory, file))
      if (!source.includes('__ModuleLoader__.load')) continue
      // Only the chat bundle's factory can export the row for a direct render; its
      // shape is asserted so a reshaped factory fails loudly instead of silently.
      const shaped = file === 'client.js' && name === 'client-ui-chat'
      if (shaped) assert.equal((source.match(/return module\.exports\}/gu) ?? []).length, 1, 'Unknown chat factory return shape')
      vm.runInContext(shaped
        ? source.replace('return module.exports}', 'module.exports.__probe = { ReasoningRow, registerChatNodeRenderers }; return module.exports}')
        : source, context, { filename: `${name}/${file}`, timeout: 30000 })
    }
  }
  for (const name of ['client-ui-react', 'client-ui-slots', 'client-ui-primitives', 'client-ui-chat']) await loadPackage(name)
  const modules = new Map()
  for (const spec of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-chat']) {
    modules.set(spec, requirer('probe')(spec))
  }
  const React = modules.get('react'), h = React.createElement
  const primitivesModule = modules.get('@deepseek-ai/dsh-client-ui-primitives')
  for (const name of ['DisclosureRow', 'TextShimmer', 'Switch', 'Button', 'Input', 'Menu', 'Modal', 'IconChevronDownOutlineRegular']) {
    assert.ok(primitivesModule[name], `Missing real primitive ${name}`)
  }
  const slotsModule = modules.get('@deepseek-ai/dsh-client-ui-slots')
  const core = new slotsModule.SlotCore()
  const hostChat = modules.get('@deepseek-ai/dsh-client-ui-chat')
  assert.ok(hostChat.__probe?.ReasoningRow, 'The chat bundle no longer exposes its ReasoningRow for a direct render')
  assert.ok(hostChat.__probe?.registerChatNodeRenderers, 'The chat bundle no longer exposes registerChatNodeRenderers')

  const disposers = [], waiting = new Map()
  const register = (options, component) => {
    const off = core.register(options, component)
    disposers.push(off)
    for (const [name, callback] of waiting) if (core.spec(name)) { waiting.delete(name); callback() }
    return off
  }
  const ctx = {
    slots: { register, registerFactory: (...args) => { const off = core.registerFactory(...args); disposers.push(off); return off },
      inject: (name, callback) => core.spec(name) ? callback() : waiting.set(name, callback) },
    effect: callback => { const off = callback(); if (typeof off === 'function') disposers.push(off) },
    inject: () => {},
    locale: { register: () => () => {}, bind: () => key => key },
  }
  // These two outer seats belong to much larger application trees. Their declarations
  // are checked in the original builds; all subsequent registrations use real SlotCore.
  register({ name: 'root', children: {
    'conversation.chat.node': { kind: 'keyed', scope: 'session' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
  } }, () => null)
  hostChat.__probe.registerChatNodeRenderers(ctx, 'detailed')
  assert.equal(core.spec('conversation.chat.reasoning.body')?.kind, 'single')
  assert.ok(core.factory('conversation.chat.reasoning.content'))
  const originalBody = core.entriesOfSlot('conversation.chat.reasoning.body')[0]
  const pluginBundle = await build({ entryPoints: [join(project, 'src/client.js')], bundle: true, write: false,
    loader: { '.epub': 'base64', '.txt': 'base64', '.md': 'text' }, format: 'iife', logLevel: 'silent', absWorkingDir: project })
  vm.runInContext(pluginBundle.outputFiles[0].text, context, { filename: 'novel-client-source.js', timeout: 30000 })
  assert.ok(pluginModule?.factory, 'No Client module factory captured from the plugin bundle')
  const plugin = pluginModule.factory(name => {
    assert.ok(modules.has(name), `Unexpected host import: ${name}`)
    return modules.get(name)
  })
  plugin.apply(ctx)
  const body = core.entriesOfSlot('conversation.chat.reasoning.body')[0]
  assert.notEqual(body, originalBody, 'Plugin body must shadow, not replace/delete, host body')
  assert.ok(core.entries('conversation.chat.reasoning.body').includes(originalBody))
  const settings = core.entriesOfSlot('plugins.bundle.config').find(entry => entry.options.key === pluginModule.id)
  assert.ok(settings, 'Plugin settings row is not keyed by its package name')
  check('real SlotCore registrations', 'host registerChatNodeRenderers + plugin apply; body priority shadowing, content Factory and package-keyed settings')

  const injected = settings.inject()
  const state = injected.hooks.novelState
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(new Error('IndexedDB hydration timed out')) }, 10000)
    const ready = () => { if (state.getSnapshot().hydrated) { clearTimeout(timer); off(); resolve() } }
    const off = state.subscribe(ready); ready()
  })
  assert.equal(state.getSnapshot().error, null)
  await injected.onSetOption('mainTitle', 'Contract title')
  await injected.onSetOption('extraTitle', 'Contract summary')
  await injected.onSetOption('enabled', false)
  const book = await injected.onImportFile({ name: 'contract.txt', size: 40,
    arrayBuffer: async () => new TextEncoder().encode('Contract novel passage.').buffer })
  await injected.onSelectBook(book.id)
  const hooks = sources => Object.fromEntries(Object.entries(sources).map(([key, source]) => [
    slotsModule.standardHookPropName(key),
    select => select(React.useSyncExternalStore(source.subscribe, source.getSnapshot)),
  ]))
  const t = key => key
  const sessionId = 'probe-session'
  const slotCalls = []
  const renderFactorySlot = (name, props) => {
    slotCalls.push({ name, ...props })
    const factory = core.factory(name)
    assert.ok(factory, `Unknown Factory ${name}`)
    return h('div', { 'data-slot-factory': name }, h(factory.component, { ...props, t }))
  }
  function ReasoningProbe() {
    const [expanded, setExpanded] = React.useState(false)
    const presentation = { settledReasoningPreview: true }
    return h(hostChat.__probe.ReasoningRow, {
      // ReasoningRow takes the raw output as `text`; the body slot then receives
      // display-ready `text` beside `rawText`, exactly as the real node renderer does.
      text: 'Native summary\n\nNative reasoning', running: true, t,
      usePresentation: select => select(presentation),
      useDisclosure: () => ({ expanded, toggle: () => setExpanded(value => !value) }),
      renderSlot: (name, props) => {
        assert.equal(name, 'conversation.chat.reasoning.body')
        const values = body.inject()
        return h(body.component, { ...props, sessionId, ...hooks(values.hooks), renderFactorySlot, t })
      },
    })
  }
  const mount = dom.window.document.createElement('main')
  dom.window.document.body.append(mount)
  const root = modules.get('react-dom/client').createRoot(mount)
  const flush = callback => modules.get('react-dom').flushSync(callback)
  const render = () => flush(() => root.render(h(React.Fragment, null,
    h('div', { 'data-conversation-session': 'probe-session' },
      h('div', { 'data-chat-flow-kind': 'assistant-step', 'data-chat-node-key': 'probe-node' }, h(ReasoningProbe))),
    h(settings.component, { ...injected, ...hooks(injected.hooks), t, view: 'page' }),
  )))
  render()
  await new Promise(resolve => setTimeout(resolve, 25))
  const header = mount.querySelector('[data-disclosure-row]')
  assert.ok(header)
  assert.equal(header.getAttribute('role'), 'button')
  assert.equal(header.getAttribute('aria-expanded'), 'false')
  const nativeNodes = [...header.querySelectorAll('*')]
  const nativeGlyphs = [...header.querySelectorAll('svg')].map(node => node.outerHTML)
  assert.ok(nativeGlyphs.length > 0)
  await injected.onSetOption('enabled', true)
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual([...header.querySelectorAll('*')], nativeNodes, 'Adapter must preserve native elements')
  assert.deepEqual([...header.querySelectorAll('svg')].map(node => node.outerHTML), nativeGlyphs, 'Adapter must not change native SVGs')
  assert.ok(header.textContent.includes('Contract title'))
  assert.ok(header.textContent.includes('Contract summary'))
  assert.deepEqual([...header.querySelectorAll('[data-shimmer-text]')].map(el => el.getAttribute('data-shimmer-text')),
    ['Contract title', 'Contract summary'])
  assert.equal(mount.querySelectorAll('[data-novel-append]').length, 0)
  check('real ReasoningRow / DisclosureRow / TextShimmer', 'plugin changes both native text and shimmer layers on actual shipped components; native SVGs remain')
  // This event is intentionally untrusted: it opens React's host row but must never claim a passage.
  flush(() => header.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(header.getAttribute('aria-expanded'), 'true')
  // DSH 0.3.0 drops the collapsed summary once the row is open; only the title remains,
  // and the adapter must keep rewriting it instead of restoring the native label.
  assert.ok(header.textContent.includes('Contract title'))
  assert.equal(header.textContent.includes('message.think'), false)
  assert.ok(slotCalls.some(call => call.name === 'conversation.chat.reasoning.content' && call.text === 'Native summary\n\nNative reasoning' && call.running === true))
  assert.ok(mount.querySelector('[data-novel-original]').textContent.includes('Native reasoning'))
  assert.ok(mount.querySelector('[data-novel-append]'))
  report.claims = state.getSnapshot().books.find(item => item.id === book.id).progress
  assert.equal(report.claims, 0, 'Untrusted DOM click must not advance book progress')
  check('untrusted-event guard', 'actual host click expands the row but imported in-memory book progress stays at zero; no trusted input is simulated')
  assert.ok(mount.querySelector('[data-novel-settings] button'))
  assert.ok(mount.querySelector('[data-novel-settings] input[type="file"]'))
  check('real body Factory props and settings primitives', 'host row passes rawText/text/running; plugin calls the actual content Factory; settings mounts with real controls and memory IndexedDB')
  await injected.onSetOption('enabled', false)
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.ok(header.textContent.includes('message.think'), 'Disabling must restore native title')
  assert.equal(mount.querySelector('[data-novel-target]'), null)
  check('restore on disable', 'native title restored and adapter target marker removed')
  // The adapter keeps the native row and only rewrites its text, so it depends on the
  // shipped title layers, disclosure row and folding anchors staying put.
  const anchors = {
    chat: { source: chat, markers: ['data-chat-flow-key', 'data-turn-process-member', 'data-turn-process-hidden'] },
    tool: { source: tool, markers: ['data-chat-call-id', 'data-tool'] },
    conversation: { source: conversation, markers: ['data-conversation-session'] },
    primitives: { source: primitives, markers: ['data-shimmer-text', 'data-disclosure-row'] },
  }
  for (const [name, { source, markers }] of Object.entries(anchors)) {
    for (const marker of markers) assert.ok(source.includes(`\`${marker}\``) || source.includes(`"${marker}"`), `Missing ${name} adapter anchor: ${marker}`)
  }
  check('adapter anchors for title layers and fold state', 'shimmer text/decoration, disclosure row, session identity and turn-process fold markers still ship; ambient DOM rescan has a contract to rescan')
  flush(() => root.unmount())
  for (const dispose of disposers.reverse()) dispose()
  assert.deepEqual(errors, [], 'Unexpected host/JSDOM runtime errors')
  report.ok = true
} catch (error) {
  report.ok = false
  report.error = error.stack ?? String(error)
  process.exitCode = 1
} finally {
  dom?.window.close()
  console.log(JSON.stringify(report, null, 2))
}
