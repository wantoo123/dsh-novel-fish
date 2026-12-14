import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { createSettingsRow } from '../src/settings.js'
import { DEFAULT_SETTINGS } from '../src/store.js'
import { HostSwitch, HostMenu, HostModal, hostPrimitives } from './helpers/host-primitives.js'
import zh from '../locale/zh.json' with { type: 'json' }
import en from '../locale/en.json' with { type: 'json' }
import manifest from '../samples/ebooks/sources.json' with { type: 'json' }

const t = (key, vars = {}) => key.split('.').reduce((value, field) => value?.[field], zh)?.replace(/\{(\w+)\}/gu, (_, key) => String(vars[key])) ?? key
const SettingsRow = createSettingsRow(React, hostPrimitives)
const control = (view, key, value = true) => view.root.find(node => typeof node.type === 'string' && node.props[key] === value)
const menu = (view, key, value = true) => view.root.findAllByType(HostMenu).find(node => node.props.anchor.props[key] === value)

function setup(settings = {}) {
  const state = { hydrated: true, books: [{ id: 'book-a', title: '测试书籍', format: 'txt', progress: 1, segmentCount: 3 }], settings: { ...DEFAULT_SETTINGS, currentBookId: 'book-a', ...settings } }
  const options = [], books = [], notices = []
  const props = { t,
    useNovelState: select => select(state), useNovelUi: select => select({ notice: null }),
    onSetOption: async (key, value) => { options.push([key, value]); state.settings[key] = value },
    onSelectBook: async id => { books.push(id); state.settings.currentBookId = id },
    onSetNotice: notice => notices.push(notice), onDeleteBook: async () => {}, onImportFile: async () => {},
  }
  return { props, state, options, books, notices }
}

async function mount(model, options) {
  let view
  await act(async () => { view = TestRenderer.create(React.createElement(SettingsRow, model.props), options) })
  return view
}

test('区域多选使用宿主 Menu，保留五类、全选和空选语义，不创建阅读入口', async () => {
  const model = setup(), view = await mount(model)
  try {
    const picker = () => menu(view, 'data-novel-type-select')
    assert.deepEqual(picker().props.items.map(item => item.id), ['reasoning', 'tool-call', 'read-file', 'command', 'file-search'])
    assert.deepEqual(picker().props.selectedIds, ['reasoning'])
    await act(async () => picker().props.anchor.props.onClick())
    assert.equal(picker().props.open, true)
    await act(async () => picker().props.onSelect('read-file'))
    assert.deepEqual(model.options.at(-1), ['targetTypes', ['reasoning', 'read-file']])
    assert.equal(picker().props.open, true)
    await act(async () => picker().props.onSelect('__all'))
    assert.deepEqual(model.options.at(-1), ['targetTypes', ['reasoning', 'tool-call', 'read-file', 'command', 'file-search']])
    await act(async () => picker().props.onSelect('__all'))
    assert.deepEqual(model.options.at(-1), ['targetTypes', []])
    assert.equal(view.root.findAllByType('select').length, 0)
    assert.equal(view.root.findAllByType('details').length, 0)
    assert.equal(view.root.findAllByType('textarea').length, 0)
    assert.equal(view.root.findAllByType('h3').length, 3)
    assert.doesNotMatch(JSON.stringify(view.toJSON()), /选择一个真实思考步骤|刷新步骤列表|阅读位置|粘贴文本|会话 session-/u)
    assert.equal(control(view, 'data-novel-progress').children.join(''), t('settings.progressValue', { progress: 1, total: 3, percent: 33 }))
    await act(async () => menu(view, 'data-novel-book-select').props.onSelect('book-a'))
    assert.deepEqual(model.books, ['book-a'])
  } finally { await act(async () => view.unmount()) }
})

test('多选存储未完成时快速重复选择只写一次，书籍进度不受影响', async () => {
  const model = setup()
  let release
  const saving = new Promise(resolve => { release = resolve })
  model.props.onSetOption = async (...values) => { model.options.push(values); await saving }
  const view = await mount(model)
  try {
    const select = menu(view, 'data-novel-type-select').props.onSelect
    await act(async () => { select('read-file'); select('command') })
    assert.deepEqual(model.options, [['targetTypes', ['reasoning', 'read-file']]])
    assert.equal(menu(view, 'data-novel-type-select').props.items.every(item => item.disabled), true)
    await act(async () => release())
    assert.equal(menu(view, 'data-novel-type-select').props.items.some(item => item.disabled), false)
    assert.equal(model.state.books[0].progress, 1)
  } finally { release(); await act(async () => view.unmount()) }
})

test('图标跟随 DSH，标题使用原生菜单，自定义后才出现宿主 Input', async () => {
  const model = setup(), view = await mount(model)
  try {
    assert.equal(view.root.findAllByType('input').filter(node => node.props.type !== 'file').length, 0)
    assert.equal(view.root.findAllByProps({ 'data-novel-preset': 'icon' }).length, 0)
    assert.doesNotMatch(JSON.stringify(view.toJSON()), /图标与折叠交互跟随 DSH/u)
    assert.deepEqual(model.options, [])
    await act(async () => menu(view, 'data-novel-preset', 'title').props.onSelect('__custom'))
    await act(async () => control(view, 'data-novel-title').props.onChange({ currentTarget: { value: '我的标题' } }))
    assert.deepEqual(model.options, [], '停止输入前不写库')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)) })
    assert.deepEqual(model.options.at(-1), ['mainTitle', '我的标题'])
  } finally { await act(async () => view.unmount()) }
})

test('自定义标题连续输入只在停顿后写一次', async () => {
  const model = setup(), view = await mount(model)
  try {
    await act(async () => menu(view, 'data-novel-preset', 'title').props.onSelect('__custom'))
    const input = control(view, 'data-novel-title')
    await act(async () => {
      for (const value of ['我', '我的', '我的标', '我的标题']) input.props.onChange({ currentTarget: { value } })
    })
    assert.deepEqual(model.options, [], '连续输入期间不落盘')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)) })
    assert.deepEqual(model.options, [['mainTitle', '我的标题']], '停顿后只写最后一次的值')
  } finally { await act(async () => view.unmount()) }
})

test('失焦立即提交还没等到停顿的标题', async () => {
  const model = setup(), view = await mount(model)
  try {
    await act(async () => menu(view, 'data-novel-preset', 'title').props.onSelect('__custom'))
    const input = control(view, 'data-novel-title')
    await act(async () => input.props.onChange({ currentTarget: { value: '失焦标题' } }))
    assert.deepEqual(model.options, [])
    await act(async () => input.props.onBlur())
    assert.deepEqual(model.options, [['mainTitle', '失焦标题']])
  } finally { await act(async () => view.unmount()) }
})

test('已保存的自定义内容保留，打开设置不会写入选项', async () => {
  const model = setup({ mainTitle: '已存标题' }), view = await mount(model)
  try {
    assert.equal(control(view, 'data-novel-title').props.defaultValue, '已存标题')
    assert.deepEqual(model.options, [])
  } finally { await act(async () => view.unmount()) }
})

test('宿主 Input 不受异步落盘旧快照控制，连续输入不会被 React 回退', async () => {
  const model = setup({ mainTitle: '已存标题' })
  let release
  const saving = new Promise(resolve => { release = resolve })
  model.props.onSetOption = async () => saving
  const view = await mount(model)
  try {
    const input = control(view, 'data-novel-title')
    await act(async () => { input.props.onChange({ currentTarget: { value: '已存标题连续输入' } }) })
    assert.equal(Object.hasOwn(input.props, 'value'), false)
    assert.equal(input.props.defaultValue, '已存标题')
    await act(async () => release())
  } finally { release(); await act(async () => view.unmount()) }
})

test('预设保存失败保留自定义模式，菜单的选中项仍然有效', async () => {
  const model = setup({ mainTitle: '已存标题' })
  let reject
  const saving = new Promise((resolve, fail) => { reject = fail })
  model.props.onSetOption = async () => saving
  const view = await mount(model)
  try {
    await act(async () => menu(view, 'data-novel-preset', 'title').props.onSelect('思考'))
    assert.equal(menu(view, 'data-novel-preset', 'title').props.selectedId, '__custom')
    await act(async () => reject(new Error('模拟保存失败')))
    const picker = menu(view, 'data-novel-preset', 'title')
    assert.equal(picker.props.selectedId, '__custom')
    assert.ok(picker.props.items.some(item => item.id === picker.props.selectedId))
    assert.equal(control(view, 'data-novel-title').props.defaultValue, '已存标题')
    assert.match(model.notices.at(-1), /模拟保存失败/u)
  } finally { await act(async () => view.unmount()) }
})

test('原生导入按钮触发隐藏文件选择；导入失败清空文件值并允许重试', async () => {
  const model = setup()
  let clicked = 0, attempts = 0, reject
  const importing = new Promise((resolve, fail) => { reject = fail })
  model.props.onImportFile = async () => { attempts++; return importing }
  const view = await mount(model, { createNodeMock: element => element.props['data-novel-file-input'] ? { click: () => { clicked++ } } : null })
  try {
    const button = () => control(view, 'data-novel-import')
    await act(async () => button().props.onClick())
    assert.equal(clicked, 1)
    const input = control(view, 'data-novel-file-input')
    assert.equal(input.props.hidden, true)
    const file = { files: [{ name: '示例.md' }], value: '示例.md' }
    await act(async () => { input.props.onChange({ currentTarget: file }); input.props.onChange({ currentTarget: file }) })
    assert.equal(attempts, 1)
    assert.equal(button().props.disabled, true)
    await act(async () => reject(new Error('模拟导入失败')))
    assert.equal(file.value, '')
    assert.equal(button().props.disabled, false)
    assert.match(model.notices.at(-1), /模拟导入失败/u)
    model.props.onImportFile = async () => { attempts++; return { segmentCount: 2 } }
    await act(async () => view.update(React.createElement(SettingsRow, { ...model.props })))
    await act(async () => control(view, 'data-novel-file-input').props.onChange({ currentTarget: file }))
    assert.equal(attempts, 2)
    assert.match(model.notices.at(-1), /导入完成：2 段/u)
    assert.equal(model.state.books[0].progress, 1)
  } finally { await act(async () => view.unmount()) }
})

test('书籍统一选择和删除，默认无说明块，书籍信息只展示书名作者格式与大小', async () => {
  const model = setup()
  model.props.sampleBooks = manifest.books
  model.state.books.push(...manifest.books.map(book => ({ ...book, id: `bundled:${book.id}`, bundledId: book.id, progress: 0, segmentCount: 8 })))
  const view = await mount(model)
  try {
    assert.equal(view.root.findAllByType('h3').length, 3)
    assert.equal(menu(view, 'data-novel-sample-select'), undefined)
    assert.equal(view.root.findAllByType('a').length, 0, 'No ordinary source/license links')
    assert.equal(view.root.findAllByType('progress')[0].props.value, 1)
    assert.doesNotMatch(JSON.stringify(view.toJSON()), /离线按需导入|各书许可|This eBook|预设，无需打字/u)
    const picker = () => menu(view, 'data-novel-book-select')
    assert.deepEqual(picker().props.items.map(item => item.id), ['', 'book-a', ...manifest.books.map(book => `bundled:${book.id}`)])
    const id = `bundled:${manifest.books[0].id}`
    await act(async () => picker().props.onSelect(id))
    assert.deepEqual(model.books, [id])
    assert.equal(model.state.books.find(book => book.id === id).progress, 0)
    await act(async () => view.update(React.createElement(SettingsRow, model.props)))
    await act(async () => control(view, 'data-novel-delete').props.onClick())
    assert.equal(view.root.findByType(HostModal).props.open, true, 'Bundled books use the normal deletion modal')
    await act(async () => view.root.findByType(HostModal).props.onClose())
    assert.deepEqual(picker().props.footer.map(item => item.id), ['__book-info'])
    await act(async () => picker().props.onSelect('__book-info'))
    assert.deepEqual(model.books, [id], 'Information is not a book selection')
    const info = view.root.findAllByType(HostModal).find(modal => modal.props.title === t('settings.bookInfo'))
    assert.equal(info.props.open, true)
    assert.equal(view.root.findAllByType('a').length, 0, '书籍信息不再有来源或许可链接')
    assert.doesNotMatch(JSON.stringify(view.toJSON()), /Gutenberg|License|许可|公有领域/u)
    const infoText = JSON.stringify(view.toJSON())
    for (const book of manifest.books) {
      assert.match(infoText, new RegExp(book.title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'))
      assert.match(infoText, new RegExp(`${Math.round(book.bytes / 1024)} KB`, 'u'))
    }
    await act(async () => info.props.onClose())
    assert.equal(view.root.findAllByType('a').length, 0)
  } finally { await act(async () => view.unmount()) }
})

test('删除使用宿主 Modal；取消不删除、保存失败可重试、快速确认不重复删除', async () => {
  const model = setup(), deleted = []
  let reject
  const removing = new Promise((resolve, fail) => { reject = fail })
  model.props.onDeleteBook = async id => { deleted.push(id); return removing }
  const view = await mount(model)
  try {
    await act(async () => control(view, 'data-novel-delete').props.onClick())
    assert.equal(view.root.findByType(HostModal).props.open, true)
    assert.match(view.root.findByType(HostModal).props.description, /测试书籍/u)
    await act(async () => view.root.findByType(HostModal).props.onClose())
    assert.equal(view.root.findByType(HostModal).props.open, false)
    assert.deepEqual(deleted, [])
    await act(async () => control(view, 'data-novel-delete').props.onClick())
    const confirm = control(view, 'data-novel-delete-confirm').props.onClick
    await act(async () => { confirm(); confirm() })
    assert.deepEqual(deleted, ['book-a'])
    await act(async () => view.root.findByType(HostModal).props.onClose())
    assert.equal(view.root.findByType(HostModal).props.open, true)
    await act(async () => reject(new Error('模拟删除失败')))
    assert.match(view.root.findByProps({ role: 'alert' }).children.join(''), /模拟删除失败/u)
    assert.equal(model.state.books[0].progress, 1)
    model.props.onDeleteBook = async id => deleted.push(id)
    await act(async () => view.update(React.createElement(SettingsRow, { ...model.props })))
    await act(async () => control(view, 'data-novel-delete-confirm').props.onClick())
    assert.deepEqual(deleted, ['book-a', 'book-a'])
    assert.equal(view.root.findByType(HostModal).props.open, false)
  } finally { await act(async () => view.unmount()) }
})

test('原生阅读开关保存时禁用并合并快速点击，不影响书籍进度', async () => {
  const model = setup({ enabled: false })
  let release, view
  const saving = new Promise(resolve => { release = resolve })
  model.props.onSetOption = async (key, value) => {
    model.options.push([key, value]); await saving
    model.state.settings[key] = value
    view.update(React.createElement(SettingsRow, { ...model.props }))
  }
  view = await mount(model)
  try {
    const toggle = () => view.root.findByProps({ 'aria-label': t('settings.enabled') })
    assert.equal(toggle().props['aria-label'], zh.settings.enabled)
    assert.equal(toggle().props['aria-checked'], false)
    const change = view.root.findAllByType(HostSwitch).find(node => node.props.label === t('settings.enabled')).props.onChange
    await act(async () => { change(true); change(true) })
    assert.deepEqual(model.options, [['enabled', true]])
    assert.equal(toggle().props.disabled, true)
    assert.equal(toggle().props['aria-checked'], false)
    await act(async () => release())
    assert.equal(toggle().props.disabled, false)
    assert.equal(toggle().props['aria-checked'], true)
    assert.equal(model.state.books[0].progress, 1)
    assert.equal(model.state.settings.currentBookId, 'book-a')
    assert.deepEqual(model.state.settings.targetTypes, DEFAULT_SETTINGS.targetTypes)
  } finally { release(); await act(async () => view.unmount()) }
})

test('阅读开关保存失败不假装开启，报错后可以重试', async () => {
  const model = setup({ enabled: false })
  model.props.onSetOption = async () => { throw new Error('模拟存储失败') }
  const view = await mount(model)
  try {
    await act(async () => view.root.findByProps({ 'aria-label': t('settings.enabled') }).props.onClick())
    const toggle = view.root.findByProps({ 'aria-label': t('settings.enabled') })
    assert.equal(toggle.props.disabled, false)
    assert.equal(toggle.props['aria-checked'], false)
    assert.match(model.notices.at(-1), /操作失败.*模拟存储失败/u)
    model.props.onSetOption = async (...values) => model.options.push(values)
    await act(async () => view.update(React.createElement(SettingsRow, { ...model.props })))
    await act(async () => view.root.findByProps({ 'aria-label': t('settings.enabled') }).props.onClick())
    assert.deepEqual(model.options, [['enabled', true]])
  } finally { await act(async () => view.unmount()) }
})

test('书库未就绪或出错时原生控件禁用，不写设置', async () => {
  for (const state of [{ hydrated: false }, { error: '模拟书库错误' }]) {
    const model = setup({ enabled: false })
    Object.assign(model.state, state)
    const view = await mount(model)
    try {
      const toggle = view.root.findByProps({ 'aria-label': t('settings.enabled') })
      assert.equal(toggle.props.disabled, true)
      assert.equal(control(view, 'data-novel-import').props.disabled, true)
      assert.equal(menu(view, 'data-novel-type-select').props.items.every(item => item.disabled), true)
      await act(async () => toggle.props.onClick())
      assert.deepEqual(model.options, [])
    } finally { await act(async () => view.unmount()) }
  }
})

test('同一区域续读默认开启，关掉后写入 continueOnReopen', async () => {
  const model = setup()
  const view = await mount(model)
  try {
    const toggle = view.root.findByProps({ 'aria-label': t('settings.continueOnReopen') })
    assert.equal(toggle.props['aria-checked'], true)
    assert.equal(view.root.findAllByType(HostSwitch).length, 2)
    await act(async () => toggle.props.onClick())
    assert.deepEqual(model.options.at(-1), ['continueOnReopen', false])
    assert.equal(model.state.settings.continueOnReopen, false)
  } finally { await act(async () => view.unmount()) }
})

test('进度调整打开/取消不写，校验整数、回退和从头开始后确认才保存', async () => {
  const model = setup(), changes = []
  model.props.onSetProgress = async (...args) => changes.push(args)
  const view = await mount(model)
  try {
    await act(async () => control(view, 'data-novel-jump').props.onClick())
    assert.deepEqual(changes, [])
    assert.equal(control(view, 'data-novel-jump-input').props.value, '2')
    await act(async () => control(view, 'data-novel-jump-input').props.onChange({ currentTarget: { value: '1.5' } }))
    await act(async () => control(view, 'data-novel-jump-confirm').props.onClick())
    assert.deepEqual(changes, [])
    assert.match(JSON.stringify(view.toJSON()), /有效范围/u)
    await act(async () => control(view, 'data-novel-back-one').props.onClick())
    assert.equal(control(view, 'data-novel-jump-input').props.value, '1')
    await act(async () => control(view, 'data-novel-jump-confirm').props.onClick())
    assert.deepEqual(changes, [['book-a', 0]])
    await act(async () => control(view, 'data-novel-jump').props.onClick())
    await act(async () => control(view, 'data-novel-restart').props.onClick())
    await act(async () => view.root.findAllByType(HostModal).find(modal => modal.props.title === zh.settings.adjustProgress).props.onClose())
    assert.equal(changes.length, 1)
  } finally { await act(async () => view.unmount()) }
})

test('按章阅读的进度对话框用宿主 Menu 选章，确认后写入章首段号', async () => {
  const model = setup({ readingMode: 'chapter' }), changes = []
  const book = model.state.books[0]
  book.segmentCount = 6
  book.progress = 2
  book.chapters = [
    { index: 0, title: '第一章 初见', start: 0, count: 2 },
    { index: 1, title: '第二章 重逢', start: 2, count: 3 },
    { index: 2, title: '', start: 5, count: 1 },
  ]
  model.props.onSetProgress = async (...args) => changes.push(args)
  const view = await mount(model)
  try {
    assert.equal(control(view, 'data-novel-progress').children.join(''),
      t('settings.chapterProgressValue', { index: 2, total: 3, percent: 33 }))
    await act(async () => control(view, 'data-novel-jump').props.onClick())
    const picker = () => menu(view, 'data-novel-jump-chapter')
    assert.deepEqual(picker().props.items.map(item => item.id), ['1', '2', '3'])
    assert.deepEqual(picker().props.items.map(item => item.label), ['第 1 章 · 第一章 初见', '第 2 章 · 第二章 重逢', '第 3 章'])
    assert.equal(picker().props.selectedId, '2', '默认选中进度所在章的章首')
    assert.equal(control(view, 'data-novel-jump-range').children.join(''), t('settings.chapterRange', { start: 3, end: 5 }))
    assert.equal(view.root.findAllByProps({ 'data-novel-jump-input': true }).length, 0, '按章时不显示段号输入框')
    await act(async () => control(view, 'data-novel-back-one').props.onClick())
    assert.equal(picker().props.selectedId, '1')
    await act(async () => picker().props.onSelect('3'))
    assert.equal(control(view, 'data-novel-jump-range').children.join(''), t('settings.chapterRange', { start: 6, end: 6 }))
    await act(async () => control(view, 'data-novel-jump-confirm').props.onClick())
    assert.deepEqual(changes, [['book-a', 5]])
    assert.equal(view.root.findAllByProps({ 'data-novel-jump-confirm': true }).length, 0)
  } finally { await act(async () => view.unmount()) }
})

test('章表超过菜单上限时改用章序号输入，仍写入章首段号', async () => {
  const model = setup({ readingMode: 'chapter' }), changes = []
  const book = model.state.books[0]
  book.chapters = Array.from({ length: 301 }, (_, index) => ({ index, title: `第${index + 1}章 标题`, start: index, count: 1 }))
  book.segmentCount = 301
  book.progress = 0
  model.props.onSetProgress = async (...args) => changes.push(args)
  const view = await mount(model)
  try {
    await act(async () => control(view, 'data-novel-jump').props.onClick())
    assert.equal(menu(view, 'data-novel-jump-chapter'), undefined, '长书不渲染上万个菜单项')
    const input = () => control(view, 'data-novel-jump-chapter-input')
    assert.equal(input().props.value, '1')
    await act(async () => input().props.onChange({ currentTarget: { value: '301' } }))
    await act(async () => control(view, 'data-novel-jump-confirm').props.onClick())
    assert.deepEqual(changes, [['book-a', 300]])
    await act(async () => control(view, 'data-novel-jump').props.onClick())
    await act(async () => control(view, 'data-novel-jump-chapter-input').props.onChange({ currentTarget: { value: '0' } }))
    await act(async () => control(view, 'data-novel-jump-confirm').props.onClick())
    assert.equal(changes.length, 1, '越界章序号不写入')
    assert.match(JSON.stringify(view.toJSON()), /有效范围/u)
  } finally { await act(async () => view.unmount()) }
})

test('按章阅读但旧书没有章表时，进度对话框仍按段调整', async () => {
  const model = setup({ readingMode: 'chapter' }), changes = []
  model.props.onSetProgress = async (...args) => changes.push(args)
  const view = await mount(model)
  try {
    assert.equal(control(view, 'data-novel-progress').children.join(''),
      t('settings.progressValue', { progress: 1, total: 3, percent: 33 }))
    await act(async () => control(view, 'data-novel-jump').props.onClick())
    assert.equal(menu(view, 'data-novel-jump-chapter'), undefined)
    assert.equal(control(view, 'data-novel-jump-input').props.value, '2')
    await act(async () => control(view, 'data-novel-jump-confirm').props.onClick())
    assert.deepEqual(changes, [['book-a', 1]])
  } finally { await act(async () => view.unmount()) }
})

test('备份恢复先校验与确认，取消不写；失败保留弹窗可重试', async () => {
  const model = setup(), restored = [], backup = { books: [{ book: { title: 'Backup' } }] }
  model.props.onReadBackup = async () => backup
  model.props.onRestoreBackup = async value => { restored.push(value); throw new Error('quota') }
  const view = await mount(model)
  try {
    const input = { files: [{ name: 'book.json' }], value: 'book.json' }
    await act(async () => control(view, 'data-novel-backup-input').props.onChange({ currentTarget: input }))
    assert.equal(input.value, '')
    assert.equal(restored.length, 0)
    const modal = () => view.root.findAllByType(HostModal).find(node => node.props.title === zh.settings.restoreBackup)
    await act(async () => modal().props.onClose())
    assert.equal(restored.length, 0)
    await act(async () => control(view, 'data-novel-backup-input').props.onChange({ currentTarget: input }))
    await act(async () => control(view, 'data-novel-restore-confirm').props.onClick())
    assert.equal(restored.length, 1)
    assert.match(JSON.stringify(view.toJSON()), /quota/u)
    model.props.onRestoreBackup = async () => ({ added: 1, reused: 0 })
    await act(async () => view.update(React.createElement(SettingsRow, { ...model.props })))
    await act(async () => control(view, 'data-novel-restore-confirm').props.onClick())
    assert.match(model.notices.at(-1), /新增 1 本/u)
    assert.equal(view.root.findAllByProps({ 'data-novel-restore-confirm': true }).length, 0)
  } finally { await act(async () => view.unmount()) }
})

test('导入完成可主动切换新书，不暗中切走当前书籍', async () => {
  const model = setup(), book = { id: 'new', title: '新书', format: 'txt', segmentCount: 2, progress: 0 }
  model.props.onImportFile = async () => { model.state.books.push(book); return book }
  const view = await mount(model)
  try {
    const input = { files: [{ name: 'new.txt' }], value: 'new.txt' }
    await act(async () => control(view, 'data-novel-file-input').props.onChange({ currentTarget: input }))
    assert.equal(model.state.settings.currentBookId, 'book-a')
    await act(async () => control(view, 'data-novel-switch-imported').props.onClick())
    assert.deepEqual(model.books, ['new'])
  } finally { await act(async () => view.unmount()) }
})

test('中英文设置文案键一致，不再含位置选择翻译', () => {
  assert.deepEqual(Object.keys(zh.settings).sort(), Object.keys(en.settings).sort())
  for (const key of ['targetType', 'typeReasoning', 'typeHint', 'importBook', 'cancel', 'confirmDelete']) {
    assert.equal(typeof zh.settings[key], 'string')
    assert.equal(typeof en.settings[key], 'string')
  }
  assert.equal(Object.hasOwn(zh.settings, 'targetKey'), false)
  for (const key of ['bookInfo', 'close', 'readingProgress']) assert.ok(zh.settings[key] && en.settings[key])
  assert.equal(zh.settings.sampleHint, undefined)
  assert.equal(en.settings.sampleHint, undefined)
  for (const key of ['sampleLicense', 'sampleSources', 'samplePgNotice']) {
    assert.equal(zh.settings[key], undefined, `产品文案不再包含 ${key}`)
    assert.equal(en.settings[key], undefined, `产品文案不再包含 ${key}`)
  }
  assert.equal(typeof zh.settings.typeHint, 'string')
  assert.equal(typeof en.settings.typeHint, 'string')
  for (const key of ['readingMode', 'modeSegment', 'modeChapter', 'modeSegmentHint', 'modeChapterHint']) {
    assert.equal(typeof zh.settings[key], 'string', key)
    assert.equal(typeof en.settings[key], 'string', key)
  }
})

test('阅读模式用宿主 Menu 只保留段/章两项，切换时写库并更新说明', async () => {
  const model = setup(), view = await mount(model)
  try {
    const picker = () => menu(view, 'data-novel-mode-select')
    assert.deepEqual(picker().props.items.map(item => item.id), ['segment', 'chapter'])
    assert.equal(picker().props.selectedId, 'segment')
    assert.equal(picker().props.items.some(item => item.id === '__custom'), false)
    assert.equal(control(view, 'data-novel-mode-hint').children.join(''), t('settings.modeSegmentHint'))

    await act(async () => picker().props.anchor.props.onClick())
    assert.equal(picker().props.open, true)
    await act(async () => picker().props.onSelect('chapter'))
    assert.deepEqual(model.options.at(-1), ['readingMode', 'chapter'])
    assert.equal(picker().props.selectedId, 'chapter')
    assert.equal(control(view, 'data-novel-mode-hint').children.join(''), t('settings.modeChapterHint'))

    const written = model.options.length
    await act(async () => picker().props.onSelect('chapter'))
    assert.equal(model.options.length, written, '重复选择当前模式不写库')
    assert.equal(model.state.settings.enabled, true, '切换模式不动其他设置')
  } finally { await act(async () => view.unmount()) }
})
