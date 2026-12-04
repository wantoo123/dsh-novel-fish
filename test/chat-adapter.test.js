import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { passageSnapshotKey } from '../src/store.js'
import { registerChatAdapter } from '../src/chat-adapter.js'
const book = { id: 'book', title: '书甲', segmentCount: 12 }

// Mirrors CURRENT 0.2.1-rc.2 DisclosureRow/TextShimmer nesting, not a replacement
// renderer. Trusted events below are handler-contract probes, NOT browser evidence.
function row({ leadingOnly = false, running = true } = {}) {
  const toggle = leadingOnly ? '' : 'role="button" tabindex="0" aria-expanded="false"'
  const leading = leadingOnly ? 'button type="button" aria-expanded="false" aria-label="Native title"' : 'span'
  const layer = highlight => `<span class="native-content"><span class="native-title" ${highlight ? 'data-shimmer-text="Native title"' : ''}>${highlight ? '' : 'Native title'}</span><span data-shimmer-decoration aria-hidden="true" class="native-separator"></span><span class="native-summary"><span class="native-text" ${highlight ? 'data-shimmer-text="Native summary"' : ''}>${highlight ? '' : 'Native summary'}</span></span></span>`
  return `<div data-variant="think"><div data-disclosure-header><div data-disclosure-row class="native-row" ${toggle}><${leading} class="native-leading"><span class="native-idle"><svg width="14" data-glyph="think"></svg></span><svg class="native-hover" data-glyph="down"></svg></${leadingOnly ? 'button' : 'span'}><span class="native-shimmer" ${running ? 'data-shimmer' : ''}>${layer(false)}${running ? `<span aria-hidden="true" inert class="native-decoration"><span class="native-sweep">${layer(true)}</span></span>` : ''}</span></div></div></div>`
}
function thought(key, content = row()) {
  return `<div data-chat-flow-kind="assistant-step" data-chat-node-key="${key}">${content}</div>`
}
const readingKey = (session, node, index = 0) => JSON.stringify([session, node, 'reasoning', index])
const settle = () => new Promise(resolve => setImmediate(resolve))

function installDom(dom) {
  const originals = Object.fromEntries(['document', 'Element', 'MutationObserver'].map(key => [key, globalThis[key]]))
  for (const key of Object.keys(originals)) globalThis[key] = dom.window[key]
  return () => {
    dom.window.close()
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}
function adapterFixture(content = thought('node-a'), session = 'session-a') {
  const dom = new JSDOM(`<body><div data-conversation-session="${session}">${content}</div></body>`)
  const restoreDom = installDom(dom)
  let settings = { enabled: true, currentBookId: 'book', targetTypes: ['reasoning'], mainTitle: '思考', extraTitle: 'Checking project structure', continueOnReopen: false }
  const claims = [], continues = [], types = [], effects = [], actions = {}
  const statuses = new Map()
  let passagesChanged
  const add = document.addEventListener.bind(document)
  document.addEventListener = (type, handler, ...args) => { actions[type] = handler; return add(type, handler, ...args) }
  let settingsChanged
  const store = {
    cacheGeneration: 0,
    stateSource: {}, settingsSource: {}, passageSource: {}, getSettingsSnapshot: () => settings,
    getSnapshot: () => ({ books: [book] }),
    subscribeSettings: fn => { settingsChanged = fn; return () => {} },
    subscribePassages: callback => { passagesChanged = callback; return () => {} },
    getPassageStatus: (_book, key) => statuses.get(key) ?? ({ kind: 'empty' }),
    claimPassage: (key, type) => { claims.push(key); types.push(type); return Promise.resolve() },
    continuePassage: (key, type) => { continues.push(key); types.push(type); return Promise.resolve() },
  }
  const ctx = { slots: { inject: (_key, fn) => fn(), register: () => () => {} }, effect: fn => { effects.push(fn()) } }
  return {
    dom, claims, continues, types, actions, start: () => registerChatAdapter(ctx, store, React, 'novel'),
    passage: (key, status) => { statuses.set(key, status); passagesChanged() },
    invalidate: () => { store.cacheGeneration += 1 },
    settings: patch => { settings = { ...settings, ...patch }; settingsChanged() },
    close: () => { effects.reverse().forEach(dispose => dispose?.()); restoreDom() },
  }
}
const trustedClick = target => ({ isTrusted: true, type: 'click', defaultPrevented: false, button: 0, target })

test('text-only adaptation retains native glyphs, shimmer layers, layout nodes and tool rows', async () => {
  const f = adapterFixture(thought('a') + thought('b') + `<div data-chat-flow-kind="tool-call">${row()}</div>`)
  try {
    const roots = document.querySelectorAll('[data-chat-flow-kind="assistant-step"] [data-variant="think"]')
    const header = roots[0].querySelector('[data-disclosure-row]')
    const leading = header.firstElementChild
    const glyphs = leading.outerHTML
    const title = header.querySelector('.native-title')
    const titleText = title.firstChild
    const nodes = [...header.querySelectorAll('*')]
    const tool = document.querySelector('[data-chat-flow-kind="tool-call"]')
    const toolHtml = tool.innerHTML
    f.start()
    assert.equal(document.querySelectorAll('[data-novel-target]').length, 2)
    assert.equal(header.firstElementChild, leading)
    assert.equal(leading.outerHTML, glyphs)
    assert.equal(title.firstChild, titleText, 'native React text node is retained')
    assert.equal(title.textContent, '思考')
    assert.equal(header.querySelector('.native-summary').textContent, 'Checking project structure')
    assert.deepEqual([...header.querySelectorAll('*')], nodes, 'no replacement title, overlay or arrow nodes')
    assert.deepEqual([...header.querySelectorAll('[data-shimmer-text]')].map(node => node.getAttribute('data-shimmer-text')), ['思考', 'Checking project structure'])
    assert.equal(header.querySelector('[data-shimmer]').hasAttribute('data-shimmer'), true)
    assert.equal(tool.innerHTML, toolHtml)
    assert.equal(document.querySelector('style, [data-novel-label], [data-novel-icon]'), null)
    assert.equal(header.querySelector('[style]'), null, 'native font/color/spacing/hover styles remain authoritative')
    // Simulate a native streaming write; disabling must restore the latest host text.
    titleText.nodeValue = 'Updated native title'
    await settle()
    assert.equal(title.textContent, '思考')
    f.settings({ enabled: false })
    assert.equal(title.textContent, 'Updated native title')
    assert.equal(header.querySelector('.native-summary').textContent, 'Native summary')
    assert.equal(header.querySelector('[data-shimmer-text]').getAttribute('data-shimmer-text'), 'Native title')
    assert.equal(leading.outerHTML, glyphs)
    assert.equal(document.querySelector('[data-novel-target]'), null)
  } finally { f.close() }
})

test('only verified user closed-to-open transitions claim; automatic, canceled and nested actions do not', async () => {
  const f = adapterFixture()
  try {
    f.start()
    const header = document.querySelector('[data-disclosure-row]')
    const nested = document.createElement('button')
    nested.textContent = 'Independent action'; header.append(nested)
    const link = document.createElement('a'); link.href = '#other'; header.append(link)
    header.dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true }))
    f.actions.click({ ...trustedClick(header), defaultPrevented: true })
    f.actions.click({ ...trustedClick(header), button: 1 })
    f.actions.click(trustedClick(nested))
    f.actions.click(trustedClick(link))
    f.actions.keydown({ isTrusted: true, type: 'keydown', key: ' ', repeat: true, target: header })
    f.actions.keydown({ isTrusted: true, type: 'keydown', key: 'Escape', target: header })
    f.actions.keydown({ isTrusted: true, type: 'keydown', key: 'Enter', target: nested })
    await settle()
    assert.equal(f.claims.length, 0)
    f.actions.click(trustedClick(header))
    assert.equal(f.claims.length, 0, 'capture is intent only')
    await settle()
    assert.equal(f.claims.length, 0, 'no host transition means no read')
    header.setAttribute('aria-expanded', 'true')
    header.append(document.createTextNode('streaming update'))
    await settle()
    assert.equal(f.claims.length, 0, 'history/automatic expansion and stream changes do not read')
    f.actions.click(trustedClick(header))
    header.setAttribute('aria-expanded', 'false')
    await settle()
    assert.equal(f.claims.length, 0, 'closing does not read')
    f.actions.click(trustedClick(header.querySelector('.native-title')))
    header.setAttribute('aria-expanded', 'true')
    assert.equal(f.claims.length, 0)
    await settle()
    assert.deepEqual(f.claims, [readingKey('session-a', 'node-a')])
  } finally { f.close() }
})

test('Enter/Space use the native toggle and thought regions get independent temporary keys', async () => {
  const f = adapterFixture(thought('node-a', row() + row()))
  try {
    f.start()
    const headers = document.querySelectorAll('[data-disclosure-row]')
    for (const [index, target] of [...headers].entries()) {
      f.actions.keydown({ isTrusted: true, type: 'keydown', key: index ? ' ' : 'Enter', repeat: false, target })
      target.setAttribute('aria-expanded', 'true')
    }
    await settle()
    assert.deepEqual(f.claims, [readingKey('session-a', 'node-a', 0), readingKey('session-a', 'node-a', 1)])
  } finally { f.close() }
})

test('leading-button mode ignores title/row clicks and keeps the native button accessible label', async () => {
  const f = adapterFixture(thought('node-a', row({ leadingOnly: true })))
  try {
    f.start()
    const header = document.querySelector('[data-disclosure-row]')
    const toggle = header.firstElementChild
    f.actions.click(trustedClick(header))
    f.actions.click(trustedClick(header.querySelector('.native-title')))
    await settle()
    assert.equal(f.claims.length, 0)
    assert.equal(toggle.getAttribute('aria-label'), 'Native title')
    f.actions.click(trustedClick(toggle.querySelector('svg')))
    toggle.setAttribute('aria-expanded', 'true')
    await settle()
    assert.equal(f.claims.length, 1)
    assert.equal(toggle.getAttribute('aria-label'), 'Native title', 'no accessible-control rewrite')
  } finally { f.close() }
})

test('book switch, disposal and removed rows cancel pending reads; rapid intent is coalesced', async () => {
  const f = adapterFixture()
  try {
    f.start()
    const header = document.querySelector('[data-disclosure-row]')
    f.actions.click(trustedClick(header))
    header.setAttribute('aria-expanded', 'true')
    f.settings({ currentBookId: 'other-book' })
    await settle()
    assert.equal(f.claims.length, 0)
    header.setAttribute('aria-expanded', 'false')
    f.actions.click(trustedClick(header)); f.actions.click(trustedClick(header))
    header.setAttribute('aria-expanded', 'true')
    await settle()
    assert.equal(f.claims.length, 1)
    header.setAttribute('aria-expanded', 'false')
    f.actions.click(trustedClick(header))
    header.setAttribute('aria-expanded', 'true')
    header.remove()
    await settle()
    assert.equal(f.claims.length, 1)
  } finally { f.close() }
})

test('关闭重开、类型移除重选和切书切回不能复活帧内旧意图', async () => {
  const f = adapterFixture()
  const frames = []
  f.dom.window.requestAnimationFrame = callback => { frames.push(callback); return frames.length }
  f.dom.window.cancelAnimationFrame = () => {}
  try {
    f.start()
    const header = document.querySelector('[data-disclosure-row]')
    for (const cancel of [
      () => { f.settings({ enabled: false }); f.settings({ enabled: true }) },
      () => { f.settings({ targetTypes: [] }); f.settings({ targetTypes: ['reasoning'] }) },
      () => { f.settings({ currentBookId: 'other' }); f.settings({ currentBookId: 'book' }) },
      () => f.invalidate(), // 持久化尚未发出设置快照时，意图代次已失效。
    ]) {
      header.setAttribute('aria-expanded', 'false')
      f.actions.click(trustedClick(header))
      header.setAttribute('aria-expanded', 'true')
      cancel()
      frames.at(-1)()
      assert.equal(f.claims.length, 0)
    }
    header.setAttribute('aria-expanded', 'false')
    f.actions.click(trustedClick(header)); header.setAttribute('aria-expanded', 'true')
    frames.at(-1)()
    assert.equal(f.claims.length, 1, '重新主动展开的新意图仍可读取')
  } finally { f.close() }
})

test('微任务回退同样不会恢复已取消的用户展开', async () => {
  const f = adapterFixture()
  try {
    f.start()
    const header = document.querySelector('[data-disclosure-row]')
    f.actions.click(trustedClick(header)); header.setAttribute('aria-expanded', 'true')
    f.settings({ enabled: false }); f.settings({ enabled: true })
    await settle()
    assert.equal(f.claims.length, 0)
  } finally { f.close() }
})

function bodyFixture() {
  const dom = new JSDOM(`<div data-conversation-session="session-a">${thought('14:assistant-step1:1')}</div>`)
  const marker = dom.window.document.createElement('div')
  dom.window.document.querySelector('[data-variant="think"]').append(marker)
  let Body
  const continues = []
  const previous = []
  const store = {
    continuePassage: (key, type) => { continues.push([key, type]); return Promise.resolve() },
    previousPassage: (key, type) => { previous.push([key, type]); return Promise.resolve() },
  }
  const ctx = { slots: { inject: (_key, fn) => fn(), register: (_options, component) => { Body = component; return () => {} } }, effect: () => {} }
  registerChatAdapter(ctx, store, React, 'novel')
  return { dom, marker, Body, continues, previous }
}

test('纯文本小说和章节位于原思考后的分隔线下；重挂载和流式更新不读取', async () => {
  const { dom, marker, Body } = bodyFixture()
  const settings = { enabled: true, currentBookId: 'book', targetTypes: ['reasoning'] }
  let status = { kind: 'ready', index: 0, passage: { text: 'A cached passage', chapterTitle: '第一章' } }
  let claims = 0
  const forwarded = []
  const props = {
    text: 'ORIGINAL MODEL THOUGHT', running: true, sessionId: 'session-a',
    useNovelSettings: selector => selector(settings),
    useNovelPassages: selector => selector({ [passageSnapshotKey('book', readingKey('session-a', '14:assistant-step1:1'))]: status }),
    useNovelState: selector => selector({ books: [book] }),
    renderFactorySlot: (name, input) => { forwarded.push({ name, ...input }); return React.createElement('p', null, input.text) }, t: key => key,
    onClaimPassage: () => { claims += 1 },
  }
  let view
  try {
    await act(async () => { view = TestRenderer.create(React.createElement(Body, props), { createNodeMock: () => marker }) })
    assert.equal(view.root.findByProps({ 'data-novel-original': true }).findByType('p').children.join(''), props.text)
    assert.equal(view.root.findByProps({ 'data-novel-passage': 1 }).children.join(''), 'A cached passage')
    const passage = view.root.findByProps({ 'data-novel-passage': 1 })
    // 高度跟正文走，不留空白；上限跟着窗口（70vh），窗口越大一页能放下的行越多。
    assert.equal(passage.props.style.maxHeight, '70vh')
    assert.equal(passage.props.style.height, undefined, '不给固定高度，短页不留下空白')
    assert.equal(passage.props.style.overflowY, 'auto')
    assert.equal(passage.props.tabIndex, 0, '溢出的完整正文支持键盘滚动')
    assert.equal(view.root.findByProps({ 'data-novel-original': true }).props.style, undefined, '不约束宿主原始正文')
    assert.equal(view.root.findByProps({ 'data-novel-label': true }).children.join(''), '书甲')
    assert.equal(view.root.findByProps({ 'data-novel-chapter': true }).children.join(''), '第一章')
    assert.equal(view.root.findByProps({ 'data-novel-progress': true }).children.join(''), 'chat.progress')
    assert.equal(view.root.findByProps({ 'data-novel-next': true }).children.join(''), 'chat.next')
    assert.equal(view.root.findAllByType('hr').length, 0, '方框内不再有分隔线')
    assert.equal(view.root.findAllByType('a').length, 0, '阅读区不出现任何链接或版权文字')
    assert.equal(view.toJSON().children[0].props['data-novel-original'], true)
    assert.equal(view.toJSON().children[1].props['data-novel-append'], true)
    assert.equal(view.toJSON().children[1].props.style.whiteSpace, 'pre-wrap')
    await act(async () => view.update(React.createElement(Body, { ...props, text: 'stream update', running: false })))
    assert.match(JSON.stringify(view.toJSON()), /stream update.*A cached passage/u)
    assert.ok(forwarded.some(input => input.name === 'conversation.chat.reasoning.content' && input.text === 'stream update' && input.running === false))
    assert.equal(claims, 0)
    await act(async () => view.unmount())
    await act(async () => { view = TestRenderer.create(React.createElement(Body, props), { createNodeMock: () => marker }) })
    assert.match(JSON.stringify(view.toJSON()), /ORIGINAL MODEL THOUGHT.*A cached passage/u)
    const literal = 'normal (prose) $100 and $200\na\n===\n    indent\nuser@example.com https://example.invalid ![image](x) <script> & text'
    status = { kind: 'ready', index: 0, passage: { text: literal } }
    await act(async () => view.update(React.createElement(Body, props)))
    assert.equal(view.root.findByProps({ 'data-novel-passage': 1 }).children.join(''), literal)
    assert.ok(forwarded.every(input => ['ORIGINAL MODEL THOUGHT', 'stream update'].includes(input.text)), '只有真实思考进入宿主 Markdown Factory')
    for (const tag of ['a', 'img', 'script', 'pre', 'h1']) assert.equal(view.root.findAllByType(tag).length, 0)
    for (const next of [undefined, { kind: 'loading' }, { kind: 'error' }, { kind: 'end' }]) {
      status = next
      await act(async () => view.update(React.createElement(Body, { ...props, running: false })))
      assert.match(JSON.stringify(view.toJSON()), /ORIGINAL MODEL THOUGHT/u)
      assert.equal(view.root.findAllByProps({ 'data-novel-passage': 1 }).length, 0)
      const notice = view.root.findByProps({ role: next?.kind === 'error' ? 'alert' : 'status' })
      assert.equal(notice.children.length, 1, '状态消息同样作为纯文本呈现')
      assert.equal(forwarded.at(-1).name, 'conversation.chat.reasoning.content')
      assert.equal(forwarded.at(-1).text, 'ORIGINAL MODEL THOUGHT')
      assert.equal(forwarded.at(-1).running, false)
    }
    assert.equal(claims, 0)
    settings.enabled = false
    await act(async () => view.update(React.createElement(Body, props)))
    assert.equal(view.root.findAllByProps({ 'data-novel-append': true }).length, 0)
  } finally { await act(async () => view?.unmount()); dom.window.close() }
})

test('按章模式：整章进同一个高度受限的可滚动方框，按钮变成上一章/下一章', async () => {
  const { dom, marker, Body, continues, previous } = bodyFixture()
  const settings = { enabled: true, currentBookId: 'book', targetTypes: ['reasoning'], readingMode: 'chapter' }
  const chapterBook = { id: 'book', title: '书甲', segmentCount: 9, chapters: [
    { index: 0, title: '第一章', start: 0, count: 3 },
    { index: 1, title: '第二章', start: 3, count: 4 },
    { index: 2, title: '第三章', start: 7, count: 2 },
  ] }
  const status = { kind: 'ready', mode: 'chapter', index: 3, end: 7, chapterIndex: 1,
    passage: { text: '整章正文\n\n第二段。', chapterTitle: '第二章', chapterIndex: 1 } }
  const props = {
    text: 'ORIGINAL MODEL THOUGHT', running: true, sessionId: 'session-a',
    useNovelSettings: selector => selector(settings),
    useNovelPassages: selector => selector({ [passageSnapshotKey('book', readingKey('session-a', '14:assistant-step1:1'))]: status }),
    useNovelState: selector => selector({ books: [chapterBook] }),
    renderFactorySlot: (name, input) => React.createElement('p', null, input.text), t: key => key,
  }
  let view
  try {
    await act(async () => { view = TestRenderer.create(React.createElement(Body, props), { createNodeMock: () => marker }) })
    const passage = view.root.findByProps({ 'data-novel-passage': 4 })
    assert.equal(passage.children.join(''), '整章正文\n\n第二段。', '一整章作为纯文本进同一个方框')
    assert.equal(passage.props.style.maxHeight, 'min(60vh, 22em)', '章节方框按一段的高度封顶，不占大半屏')
    assert.equal(passage.props.style.height, undefined, '不用固定高度撑开方框')
    assert.equal(passage.props.style.overflowY, 'auto', '超出部分在框内滚动')
    assert.equal(view.root.findByProps({ 'data-novel-chapter': true }).children.join(''), '第二章')
    assert.equal(view.root.findByProps({ 'data-novel-progress': true }).children.join(''), 'chat.chapterProgress')
    assert.equal(view.root.findByProps({ 'data-novel-prev': true }).children.join(''), 'chat.prevChapter')
    assert.equal(view.root.findByProps({ 'data-novel-next': true }).children.join(''), 'chat.nextChapter')

    await act(async () => view.root.findByProps({ 'data-novel-prev': true }).props.onClick())
    await act(async () => view.root.findByProps({ 'data-novel-next': true }).props.onClick())
    const key = readingKey('session-a', '14:assistant-step1:1')
    assert.deepEqual(previous, [[key, 'reasoning']], '「上一章」走 previousPassage')
    assert.deepEqual(continues, [[key, 'reasoning']], '「下一章」走 continuePassage')

    // 第一章没有上一章；读完状态只留可回退的按钮。
    status.kind = 'end'
    status.mode = 'chapter'
    await act(async () => view.update(React.createElement(Body, { ...props, running: false })))
    assert.equal(view.root.findAllByProps({ 'data-novel-passage': 4 }).length, 0)
    assert.equal(view.root.findByProps({ 'data-novel-prev': true }).children.join(''), 'chat.prevChapter')
    assert.equal(view.root.findAllByProps({ 'data-novel-next': true }).length, 0)
  } finally { await act(async () => view?.unmount()); dom.window.close() }
})

function toolRow(name, variant, callId) {
  const native = row().replace('data-variant="think"', `data-tool="${name}" data-variant="${variant}"`)
  return `<div data-chat-flow-kind="tool-call" data-chat-node-key="tools"><div data-chat-call-id="${callId}">${native.slice(0, -6)}<p data-native-output>真实工具输入输出</p>${native.slice(-6)}</div></div>`
}
function commandRow() {
  return '<div data-chat-flow-kind="tool-call" data-chat-node-key="tools"><div data-chat-call-id="command"><div class="native-command-card"><div data-sample="bash" data-variant="bash" role="button" aria-expanded="false" tabindex="0"><span><svg data-glyph="bash"></svg></span><span><span><span>运行命令</span><span data-shimmer-decoration></span><span>原生摘要</span></span></span></div><pre data-native-output>exit code: 0</pre></div></div></div>'
}

test('五类区域独立定位，工具原正文保持且分隔线下只追加一次，卸载清理', async () => {
  const f = adapterFixture(thought('thought') + toolRow('web_fetch', 'read', 'other') + toolRow('read', 'read', 'read') + toolRow('grep', 'search', 'search') + commandRow())
  try {
    f.start()
    f.settings({ targetTypes: ['reasoning', 'tool-call', 'read-file', 'command', 'file-search'] })
    const outputs = [...document.querySelectorAll('[data-native-output]')]
    const originalOutputs = outputs.map(node => node.outerHTML)
    const headers = [...document.querySelectorAll('[data-disclosure-row], [data-sample="bash"]')]
    for (const header of headers) {
      f.actions.click(trustedClick(header))
      header.setAttribute('aria-expanded', 'true')
    }
    await settle()
    assert.deepEqual(f.types, ['reasoning', 'tool-call', 'read-file', 'file-search', 'command'])
    const literal = '价格 $100 and $200 (正文) user@example.com\na\n===\n![x](https://invalid)'
    for (const [index, key] of f.claims.entries()) f.passage(key, { kind: 'ready', index, passage: { text: literal, chapterTitle: '章节甲' } })
    await settle()
    assert.equal(document.querySelectorAll('[data-novel-append]').length, 4, '思考正文由其原生body slot负责')
    for (const append of document.querySelectorAll('[data-novel-append]')) {
      assert.equal(append.querySelectorAll('hr').length, 0)
      assert.ok(append.previousElementSibling.hasAttribute('data-native-output'), '小说位于原生工具正文之后')
      assert.equal(append.querySelector('[data-novel-label]').textContent, '书甲')
      assert.match(append.querySelector('[data-novel-chapter]').textContent, /章节甲/u)
      assert.equal(append.lastElementChild.textContent, literal)
      assert.equal(append.lastElementChild.style.maxHeight, '70vh')
      assert.equal(append.lastElementChild.style.height, '')
      assert.equal(append.lastElementChild.style.overflowY, 'auto')
      assert.equal(append.lastElementChild.tabIndex, 0)
      assert.equal(append.querySelector('a, img, script, pre, h1'), null)
    }
    assert.deepEqual(outputs.map(node => node.outerHTML), originalOutputs)
    f.settings({ targetTypes: ['reasoning'] })
    assert.equal(document.querySelectorAll('[data-novel-append]').length, 0)
    assert.deepEqual(outputs.map(node => node.outerHTML), originalOutputs)
  } finally { f.close() }
})

test('工具自动展开及内部文件链接不消耗，折叠重挂载仍用稳定callId键', async () => {
  const f = adapterFixture(toolRow('read', 'read', 'call-a'))
  try {
    f.start(); f.settings({ targetTypes: ['read-file'] })
    let header = document.querySelector('[data-disclosure-row]')
    header.setAttribute('aria-expanded', 'true')
    await settle()
    assert.equal(f.claims.length, 0)
    const link = document.createElement('button'); header.append(link)
    f.actions.click(trustedClick(link)); await settle()
    assert.equal(f.claims.length, 0)
    header.setAttribute('aria-expanded', 'false')
    f.actions.click(trustedClick(header)); header.setAttribute('aria-expanded', 'true'); await settle()
    const key = f.claims[0]
    document.querySelector('[data-chat-flow-kind]').outerHTML = toolRow('read', 'read', 'call-a')
    await settle()
    header = document.querySelector('[data-disclosure-row]')
    f.actions.click(trustedClick(header)); header.setAttribute('aria-expanded', 'true'); await settle()
    assert.deepEqual(f.claims, [key, key], '组件重挂载不生成另一个阅读缓存键')
    assert.equal(f.types[0], 'read-file')
  } finally { f.close() }
})

test('native thought remains visible when its DOM identity is unavailable', async () => {
  const { dom, Body } = bodyFixture()
  let view
  try {
    await act(async () => { view = TestRenderer.create(React.createElement(Body, {
      text: 'REAL THOUGHT BEFORE IDENTITY', running: false,
      useNovelSettings: select => select({ enabled: true, targetTypes: ['reasoning'] }),
      useNovelPassages: select => select({}), useNovelState: select => select({ books: [] }),
      renderFactorySlot: (_name, input) => input.text, t: key => key,
    }), { createNodeMock: () => null }) })
    assert.match(JSON.stringify(view.toJSON()), /REAL THOUGHT BEFORE IDENTITY/u)
    assert.equal(view.root.findAllByProps({ 'data-novel-append': true }).length, 0)
  } finally { await act(async () => view?.unmount()); dom.window.close() }
})

test('默认关闭续读时同一区域重复主动展开仍走缓存 claim', async () => {
  const f = adapterFixture(thought('node-a'))
  try {
    f.start()
    const header = document.querySelector('[data-disclosure-row]')
    for (let index = 0; index < 2; index += 1) {
      header.setAttribute('aria-expanded', 'false')
      f.actions.click(trustedClick(header))
      header.setAttribute('aria-expanded', 'true')
      await settle()
    }
    assert.equal(f.continues.length, 0)
    assert.deepEqual(f.claims, [readingKey('session-a', 'node-a'), readingKey('session-a', 'node-a')])
  } finally { f.close() }
})

test('开启续读后同一区域主动展开改为继续下一段，非可信事件仍不读', async () => {
  const f = adapterFixture(thought('node-a'))
  try {
    f.start()
    f.settings({ continueOnReopen: true })
    const header = document.querySelector('[data-disclosure-row]')
    header.setAttribute('aria-expanded', 'false')
    f.actions.click({ ...trustedClick(header), isTrusted: false })
    header.setAttribute('aria-expanded', 'true')
    await settle()
    assert.equal(f.continues.length, 0, '未验证的用户事件不推进阅读')
    for (let index = 0; index < 2; index += 1) {
      header.setAttribute('aria-expanded', 'false')
      f.actions.click(trustedClick(header))
      header.setAttribute('aria-expanded', 'true')
      await settle()
    }
    assert.deepEqual(f.continues, [readingKey('session-a', 'node-a'), readingKey('session-a', 'node-a')])
    assert.equal(f.claims.length, 0)
  } finally { f.close() }
})

test('流式文本和属性变更在同一帧内只合并成一次重扫', async () => {
  const f = adapterFixture(thought('node-a'))
  const frames = []
  let cancelled = 0
  f.dom.window.requestAnimationFrame = callback => { frames.push(callback); return frames.length }
  f.dom.window.cancelAnimationFrame = () => { cancelled += 1 }
  try {
    f.start()
    const title = document.querySelector('.native-title')
    for (let index = 0; index < 4; index += 1) title.firstChild.nodeValue = `stream ${index}`
    document.querySelector('[data-disclosure-row]').setAttribute('data-state', 'open')
    await settle()
    assert.equal(frames.length, 1, '一帧内的多次变更共享一次刷新，而不是每个 token 全量扫描')
    frames[0]()
    assert.equal(title.textContent, '思考')
    assert.equal(cancelled, 0)
  } finally { f.close() }
})

test('阅读方框显示书名、章节、进度和下一段按钮，正文保持纯文本', async () => {
  const { dom, marker, Body, continues } = bodyFixture()
  const settings = { enabled: true, currentBookId: 'book', targetTypes: ['reasoning'] }
  let status = { kind: 'ready', index: 12, passage: { text: 'PG prose <img src=x> $100', chapterTitle: '第一章' } }
  const props = {
    text: 'REAL HOST THOUGHT', running: true, sessionId: 'session-a',
    useNovelSettings: select => select(settings),
    useNovelPassages: select => select({ [passageSnapshotKey(settings.currentBookId, readingKey('session-a', '14:assistant-step1:1'))]: status }),
    useNovelState: select => select({ books: [book] }),
    renderFactorySlot: (_name, input) => React.createElement('p', null, input.text), t: key => key,
  }
  let view
  try {
    await act(async () => { view = TestRenderer.create(React.createElement(Body, props), { createNodeMock: () => marker }) })
    const append = view.root.findByProps({ 'data-novel-append': true })
    assert.equal(append.props.style.borderRadius, '10px')
    assert.equal(append.props.style.border, '1px solid var(--dsw-alias-border-l2)')
    const passage = view.root.findByProps({ 'data-novel-passage': 13 })
    assert.equal(passage.children.join(''), status.passage.text, 'novel stays literal text')
    assert.equal(view.root.findAllByType('img').length, 0)
    assert.equal(view.root.findAllByType('a').length, 0, '阅读区不出现任何链接或版权文字')
    assert.doesNotMatch(JSON.stringify(view.toJSON()), /Gutenberg|License|许可/u)
    await act(async () => view.root.findByProps({ 'data-novel-next': true }).props.onClick())
    assert.deepEqual(continues, [[readingKey('session-a', '14:assistant-step1:1'), 'reasoning']])
    for (const next of [{ kind: 'loading' }, { kind: 'end' }, { kind: 'error' }]) {
      status = next
      await act(async () => view.update(React.createElement(Body, props)))
      assert.equal(view.root.findAllByProps({ 'data-novel-next': true }).length, 0, '状态消息没有下一段按钮')
      assert.equal(view.root.findAllByType('a').length, 0)
    }
  } finally { await act(async () => view?.unmount()); dom.window.close() }
})

test('工具阅读方框与思考方框一致：纯文本、无链接、下一段按钮续读同一区域', async () => {
  const f = adapterFixture(toolRow('read', 'read', 'call-a') + commandRow())
  try {
    f.start(); f.settings({ targetTypes: ['read-file', 'command'] })
    const outputs = [...document.querySelectorAll('[data-native-output]')]
    const originalOutputs = outputs.map(node => node.outerHTML)
    for (const header of document.querySelectorAll('[data-disclosure-row], [data-sample="bash"]')) {
      f.actions.click(trustedClick(header)); header.setAttribute('aria-expanded', 'true')
    }
    await settle()
    for (const [index, key] of f.claims.entries()) f.passage(key, { kind: 'ready', index, passage: { text: 'Literal <script> & prose', chapterTitle: '第二章' } })
    await settle()
    assert.equal(document.querySelectorAll('[data-novel-append]').length, 2)
    for (const append of document.querySelectorAll('[data-novel-append]')) {
      assert.equal(append.querySelector('a, img, script, details'), null)
      assert.equal(append.querySelector('[data-novel-label]').textContent, '书甲')
      assert.equal(append.querySelector('[data-novel-chapter]').textContent, '第二章')
      assert.ok(append.querySelector('[data-novel-progress]').textContent)
      assert.equal(append.querySelector('[data-novel-passage]').textContent, 'Literal <script> & prose')
      assert.ok(append.querySelector('[data-novel-next]'))
    }
    const before = f.continues.length
    document.querySelector('[data-novel-next]').dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true }))
    assert.equal(f.continues.length, before + 1, '下一段按钮请求下一段而不是重新claim')
    assert.deepEqual(outputs.map(node => node.outerHTML), originalOutputs)
    f.settings({ mainTitle: 'New title' })
    assert.equal(document.querySelectorAll('[data-novel-append]').length, 2, '刷新不会重复方框')
    f.settings({ targetTypes: ['reasoning'] })
    assert.equal(document.querySelectorAll('[data-novel-append]').length, 0)
  } finally { f.close() }
})

test('换页把正文滚回页首，读者不会从新段落中间开始；同一页重渲染不打断阅读位置', async () => {
  const { dom, marker, Body } = bodyFixture()
  const settings = { enabled: true, currentBookId: 'book', targetTypes: ['reasoning'] }
  const passageNode = { scrollTop: 180 }
  const snapshot = status => ({ [passageSnapshotKey('book', readingKey('session-a', '14:assistant-step1:1'))]: status })
  let status = { kind: 'ready', index: 0, passage: { text: '第一页正文', chapterTitle: '第一章' } }
  const props = status => ({
    text: 'REAL HOST THOUGHT', running: true, sessionId: 'session-a',
    useNovelSettings: select => select(settings),
    useNovelPassages: select => select(snapshot(status)),
    useNovelState: select => select({ books: [book] }),
    renderFactorySlot: (_name, input) => React.createElement('p', null, input.text), t: key => key,
  })
  let view
  try {
    await act(async () => {
      view = TestRenderer.create(React.createElement(Body, props(status)), {
        createNodeMock: element => element.props['data-novel-passage'] === undefined ? marker : passageNode,
      })
    })
    assert.equal(passageNode.scrollTop, 0, '第一页从页首开始')
    passageNode.scrollTop = 180
    status = { kind: 'ready', index: 1, passage: { text: '第二页正文', chapterTitle: '第一章' } }
    await act(async () => { view.update(React.createElement(Body, props(status))) })
    assert.equal(passageNode.scrollTop, 0, '换页回到页首，而不是沿用上一页的滚动位置')
    passageNode.scrollTop = 90
    await act(async () => { view.update(React.createElement(Body, props(status))) })
    assert.equal(passageNode.scrollTop, 90, '同一页的设置或流式更新不重置阅读位置')
  } finally { await act(async () => view?.unmount()); dom.window.close() }
})
