import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, NovelStore, TARGET_TYPES, passageSnapshotKey } from '../src/store.js'
import { MemoryStorage } from './helpers/memory-storage.js'

function makeStore({ delayReads = 0 } = {}) {
  const storage = new MemoryStorage({
    books: [
      { id: 'book-a', title: 'A/B/C', format: 'txt', segmentCount: 3, progress: 0 },
      { id: 'book-b', title: 'Other', format: 'md', segmentCount: 2, progress: 0 },
    ],
    settings: { ...DEFAULT_SETTINGS, currentBookId: 'book-a' },
    passages: {
      'book-a': [{ text: 'A' }, { text: 'B' }, { text: 'C' }],
      'book-b': [{ text: 'X' }, { text: 'Y' }],
    },
    delayReads,
  })
  return { store: new NovelStore(storage), storage }
}

test('initialization and history-like observation do not consume passages', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal(store.getPassageStatus('book-a', 'A').kind, 'empty')
  assert.equal(storage.reads, 0)
})

test('injected snapshot sources stay stable and passage subscriptions do not consume text', async () => {
  const { store, storage } = makeStore()
  const source = store.passageSource
  const initialSnapshot = source.getSnapshot()
  let notifications = 0
  const unsubscribe = source.subscribe(() => { notifications += 1 })
  await store.ready

  assert.equal(storage.reads, 0)
  assert.strictEqual(store.passageSource, source)
  assert.strictEqual(source.getSnapshot(), initialSnapshot)
  const result = await store.claimPassage('A')
  const loadedSnapshot = source.getSnapshot()
  assert.equal(result.passage.text, 'A')
  assert.equal(loadedSnapshot[passageSnapshotKey('book-a', 'A')].kind, 'ready')
  assert.notStrictEqual(loadedSnapshot, initialSnapshot)
  assert.ok(notifications >= 2)

  const afterReady = notifications
  await store.claimPassage('A')
  assert.strictEqual(source.getSnapshot(), loadedSnapshot)
  assert.equal(notifications, afterReady)
  assert.equal(storage.books.get('book-a').progress, 1)
  unsubscribe()
  store.dispose()
})

test('A repeats from its page cache; the first expansion of B gets the next passage', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const a1 = await store.claimPassage('A')
  const a2 = await store.claimPassage('A')
  assert.equal(a1.passage.text, 'A')
  assert.equal(a2.passage.text, 'A')
  assert.equal(storage.books.get('book-a').progress, 1)
  assert.equal(storage.reads, 1)

  const b = await store.claimPassage('B')
  assert.equal(b.passage.text, 'B')
  assert.equal(storage.books.get('book-a').progress, 2)
})

test('concurrent repeated clicks on one target share a single passage load', async () => {
  const { store, storage } = makeStore({ delayReads: 20 })
  await store.ready
  const [first, repeated] = await Promise.all([
    store.claimPassage('A'),
    store.claimPassage('A'),
  ])
  assert.equal(first.passage.text, 'A')
  assert.equal(repeated.passage.text, 'A')
  assert.equal(storage.reads, 1)
  assert.equal(storage.books.get('book-a').progress, 1)
})

test('a failed passage read leaves progress unchanged and can be retried', async () => {
  const { store, storage } = makeStore()
  await store.ready
  storage.failNextRead = true
  const failed = await store.claimPassage('A')
  assert.equal(failed.kind, 'error')
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal(store.getPassageStatus('book-a', 'A').kind, 'error')

  const retried = await store.claimPassage('A')
  assert.equal(retried.passage.text, 'A')
  assert.equal(storage.books.get('book-a').progress, 1)
})

test('page remount clears step cache but resumes from stored per-book progress', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('old-step')).passage.text, 'A')
  store.dispose()

  const remounted = new NovelStore(storage)
  await remounted.ready
  assert.equal(remounted.getPassageStatus('book-a', 'old-step').kind, 'empty')
  const result = await remounted.claimPassage('old-step')
  assert.equal(result.passage.text, 'B')
  assert.equal(result.index, 1)
  assert.equal(storage.books.get('book-a').progress, 2)
})

test('book switching clears temporary passages and keeps each book progress separate', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  await store.selectBook('book-b')
  assert.equal(store.getPassageStatus('book-b', 'A').kind, 'empty')
  assert.equal((await store.claimPassage('A')).passage.text, 'X')
  assert.equal(storage.books.get('book-a').progress, 1)
  assert.equal(storage.books.get('book-b').progress, 1)

  await store.selectBook('book-a')
  assert.equal((await store.claimPassage('B')).passage.text, 'B')
  assert.equal(storage.books.get('book-a').progress, 2)
})

function gateNextCall(storage, method) {
  let release
  let entered
  const blocked = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const original = storage[method].bind(storage)
  let gated = false
  storage[method] = async (...args) => {
    if (!gated) {
      gated = true
      entered(args)
      await blocked
    }
    return original(...args)
  }
  return { entered: started, release }
}

test('deleting while a progress save is pending cannot resurrect the removed book', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'updateBook')
  const reading = store.claimPassage('A')
  await gate.entered
  const deleting = store.deleteBook('book-a')
  gate.release()
  assert.equal((await reading).kind, 'empty')
  await deleting
  assert.equal(storage.books.has('book-a'), false)
  assert.equal(await storage.getSegment('book-a', 0), null)
  assert.deepEqual(store.getSnapshot().books.map(book => book.id), ['book-b'])
  assert.equal(store.getSettingsSnapshot().currentBookId, 'book-b')
  store.dispose()
})

test('switching during a pending progress save rolls back the undisplayed passage', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'updateBook')
  const reading = store.claimPassage('A')
  await gate.entered
  const switching = store.selectBook('book-b')
  gate.release()
  assert.equal((await reading).kind, 'empty')
  await switching
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal(store.getPassageStatus('book-a', 'A').kind, 'empty')
  assert.equal(store.getSettingsSnapshot().currentBookId, 'book-b')
  await store.selectBook('book-a')
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  store.dispose()
})

test('rapid type and title settings merge with the latest queued settings', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'saveSettings')
  const first = store.setOption('mainTitle', '思考')
  await gate.entered
  const second = store.setOption('targetTypes', ['reasoning', 'command'])
  const third = store.setOption('extraTitle', 'Checking project structure')
  gate.release()
  await Promise.all([first, second, third])
  assert.equal(store.getSettingsSnapshot().mainTitle, '思考')
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, ['reasoning', 'command'])
  assert.equal(store.getSettingsSnapshot().extraTitle, 'Checking project structure')
  assert.deepEqual(storage.settings, store.getSettingsSnapshot())
  store.dispose()
})

test('rapid book B then A selection honors the final queued choice', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'saveSettings')
  const first = store.selectBook('book-b')
  await gate.entered
  const second = store.selectBook('book-a')
  gate.release()
  await Promise.all([first, second])
  assert.equal(store.getSettingsSnapshot().currentBookId, 'book-a')
  assert.equal(storage.settings.currentBookId, 'book-a')
  store.dispose()
})

test('concurrent book deletions use serialized current state without restoring removed rows', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'deleteBook')
  const first = store.deleteBook('book-a')
  await gate.entered
  const second = store.deleteBook('book-b')
  gate.release()
  await Promise.all([first, second])
  assert.deepEqual(store.getSnapshot().books, [])
  assert.equal(store.getSettingsSnapshot().currentBookId, null)
  assert.deepEqual([...storage.books.keys()], [])
  assert.equal(storage.settings.currentBookId, null)
  store.dispose()
})

test('an unchanged selection or deletion of another book preserves the ready page cache', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const first = await store.claimPassage('A')
  await store.selectBook('book-a')
  assert.equal(await store.claimPassage('A'), first)
  await store.deleteBook('book-b')
  assert.equal(await store.claimPassage('A'), first)
  assert.equal(storage.books.get('book-a').progress, 1)
  store.dispose()
})

test('a claim requested after a book-switch intent reads the newly selected book', async () => {
  const { store } = makeStore()
  await store.ready
  const switching = store.selectBook('book-b')
  const reading = store.claimPassage('B')
  await switching
  assert.equal((await reading).passage.text, 'X')
  store.dispose()
})

test('failed atomic deletion leaves selection and the selected book usable', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const first = await store.claimPassage('A')
  storage.deleteBook = async () => { throw new Error('delete quota failure') }
  await assert.rejects(store.deleteBook('book-a'), /delete quota failure/u)
  assert.equal(storage.books.has('book-a'), true)
  assert.equal(store.getSnapshot().books.some(book => book.id === 'book-a'), true)
  assert.equal(store.getSettingsSnapshot().currentBookId, 'book-a')
  assert.equal(storage.settings.currentBookId, 'book-a')
  assert.equal(await store.claimPassage('A'), first)
  assert.equal(storage.books.get('book-a').progress, 1)
  store.dispose()
})

test('failed switching cancels an unfinished read without leaving a stuck loading status', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'updateBook')
  const reading = store.claimPassage('A')
  await gate.entered
  storage.saveSettings = async () => { throw new Error('settings quota failure') }
  const switching = store.selectBook('book-b')
  const rejected = assert.rejects(switching, /settings quota failure/u)
  gate.release()
  assert.equal((await reading).kind, 'empty')
  await rejected
  assert.equal(store.getPassageStatus('book-a', 'A').kind, 'empty')
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  store.dispose()
})

test('failed hydration blocks later mutations instead of replacing stored settings with defaults', async () => {
  const { storage } = makeStore()
  let writes = 0
  storage.load = async () => { throw new Error('read unavailable') }
  storage.saveSettings = async () => { writes += 1 }
  const store = new NovelStore(storage)
  await store.ready
  assert.match(store.getSnapshot().error, /read unavailable/u)
  await assert.rejects(store.setOption('mainTitle', '思考'), /本地书库不可用/u)
  await assert.rejects(store.selectBook('book-b'), /本地书库不可用/u)
  await assert.rejects(store.deleteBook('book-a'), /本地书库不可用/u)
  await assert.rejects(store.importFile({ name: 'new.txt', text: async () => 'Text.' }), /本地书库不可用/u)
  assert.equal((await store.claimPassage('A')).kind, 'error')
  assert.equal(writes, 0)
  assert.equal(storage.settings.currentBookId, 'book-a')
  store.dispose()
})

test('type settings preserve existing books/progress while dropping obsolete location lists', async () => {
  const storage = new MemoryStorage({
    books: [{ id: 'existing', title: '原书库', format: 'txt', segmentCount: 3, progress: 2 }],
    settings: { enabled: true, targetType: 'reasoning', currentBookId: 'existing', mainTitle: '原自定义标题', targets: [{ sessionId: 'old-session', nodeKey: 'old-step' }], targetKey: 'old-step' },
    passages: { existing: [{ text: 'A' }, { text: 'B' }, { text: 'C' }] },
  })
  const store = new NovelStore(storage)
  await store.ready
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, ['reasoning'])
  assert.equal(Object.hasOwn(store.getSettingsSnapshot(), 'targetType'), false)
  assert.equal(store.getSettingsSnapshot().mainTitle, '原自定义标题')
  assert.equal(Object.hasOwn(store.getSettingsSnapshot(), 'targets'), false)
  assert.equal(Object.hasOwn(store.getSettingsSnapshot(), 'targetKey'), false)
  assert.equal(store.getSnapshot().books[0].progress, 2)
  assert.equal(storage.reads, 0)
  await assert.rejects(store.setOption('targetType', 'reasoning'), /未知设置项/u)
  await assert.rejects(store.setOption('targetKey', 'another-step'), /未知设置项/u)
  await store.setOption('targetTypes', ['reasoning'])
  assert.equal(Object.hasOwn(storage.settings, 'targetType'), false)
  assert.equal(Object.hasOwn(storage.settings, 'targets'), false)
  assert.equal(Object.hasOwn(storage.settings, 'targetKey'), false)
  assert.equal(storage.books.get('existing').progress, 2)
  store.dispose()
})

test('disabling before a queued claim executes prevents the audited progress leak', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'saveSettings')
  const disabling = store.setOption('enabled', false)
  await gate.entered
  const reading = store.claimPassage('queued')
  gate.release()
  await disabling
  assert.equal((await reading).kind, 'empty')
  assert.equal(store.getSettingsSnapshot().enabled, false)
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal(storage.reads, 0)
  store.dispose()
})

for (const boundary of ['getSegment', 'updateBook']) {
  test(`disable intent cancels a pending ${boundary} and preserves ready passages`, async () => {
    const { store, storage } = makeStore()
    await store.ready
    const ready = await store.claimPassage('cached')
    const gate = gateNextCall(storage, boundary)
    const reading = store.claimPassage('pending')
    await gate.entered
    const disabling = store.setOption('enabled', false)
    assert.equal(store.getPassageStatus('book-a', 'pending').kind, 'empty')
    assert.strictEqual(store.getPassageStatus('book-a', 'cached'), ready)
    gate.release()
    assert.equal((await reading).kind, 'empty')
    await disabling
    assert.equal(storage.books.get('book-a').progress, 1)
    assert.equal(store.getSnapshot().books[0].progress, 1)
    await store.setOption('enabled', true)
    assert.strictEqual(await store.claimPassage('cached'), ready)
    assert.equal((await store.claimPassage('pending')).passage.text, 'B')
    store.dispose()
  })
}

test('a failed disable write still cancels the unfinished read without losing ready cache', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const ready = await store.claimPassage('cached')
  const gate = gateNextCall(storage, 'updateBook')
  const reading = store.claimPassage('pending')
  await gate.entered
  storage.saveSettings = async () => { throw new Error('settings quota failure') }
  const rejected = assert.rejects(store.setOption('enabled', false), /settings quota failure/u)
  gate.release()
  assert.equal((await reading).kind, 'empty')
  await rejected
  assert.equal(store.getSettingsSnapshot().enabled, true)
  assert.equal(storage.books.get('book-a').progress, 1)
  assert.equal(store.getPassageStatus('book-a', 'pending').kind, 'empty')
  assert.strictEqual(await store.claimPassage('cached'), ready)
  assert.equal((await store.claimPassage('pending')).passage.text, 'B')
  store.dispose()
})

test('a canceled read failure stays empty and does not consume progress', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'getSegment')
  const reading = store.claimPassage('pending')
  await gate.entered
  storage.failNextRead = true
  const disabling = store.setOption('enabled', false)
  gate.release()
  assert.equal((await reading).kind, 'empty')
  await disabling
  assert.equal(store.getPassageStatus('book-a', 'pending').kind, 'empty')
  assert.equal(storage.books.get('book-a').progress, 0)
  store.dispose()
})

test('a failed progress save does not publish or consume a passage and remains retryable', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const updateBook = storage.updateBook.bind(storage)
  storage.updateBook = async () => { throw new Error('progress quota failure') }
  const failed = await store.claimPassage('pending')
  assert.equal(failed.kind, 'error')
  assert.match(failed.message, /progress quota failure/u)
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal(store.getSnapshot().books[0].progress, 0)
  storage.updateBook = updateBook
  assert.equal((await store.claimPassage('pending')).passage.text, 'A')
  store.dispose()
})

test('all selected types persist and accept reads, including an intentionally empty selection', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const selected = [...TARGET_TYPES]
  await store.setOption('targetTypes', selected)
  selected.length = 0
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, TARGET_TYPES)
  assert.deepEqual(storage.settings.targetTypes, TARGET_TYPES)
  assert.equal(Object.hasOwn(storage.settings, 'targetType'), false)
  for (const [index, type] of TARGET_TYPES.entries()) {
    assert.equal((await store.claimPassage(type, type)).kind, index < 3 ? 'ready' : 'end')
  }
  assert.equal(storage.reads, 3)
  await store.setOption('targetTypes', [])
  assert.equal((await store.claimPassage('not-selected', 'command')).kind, 'empty')
  assert.equal(storage.reads, 3)
  store.dispose()
  const remounted = new NovelStore(storage)
  await remounted.ready
  assert.deepEqual(remounted.getSettingsSnapshot().targetTypes, [])
  assert.equal((await remounted.claimPassage('not-selected')).kind, 'empty')
  remounted.dispose()
})

for (const type of TARGET_TYPES) {
  test(`${type} can be selected alone and survives remount without consuming unrelated types`, async () => {
    const { store, storage } = makeStore()
    await store.ready
    await store.setOption('targetTypes', [type])
    store.dispose()
    const remounted = new NovelStore(storage)
    await remounted.ready
    assert.deepEqual(remounted.getSettingsSnapshot().targetTypes, [type])
    const otherType = type === 'reasoning' ? 'command' : 'reasoning'
    assert.equal((await remounted.claimPassage('other', otherType)).kind, 'empty')
    assert.equal(storage.reads, 0)
    assert.equal((await remounted.claimPassage(`${type}:step`, type)).passage.text, 'A')
    assert.equal(storage.books.get('book-a').progress, 1)
    remounted.dispose()
  })
}

test('invalid type selections reject without persisting or replacing the current selection', async () => {
  const { store, storage } = makeStore()
  await store.ready
  for (const value of [null, 'reasoning', ['unknown'], ['reasoning', 'reasoning'], [false]]) {
    await assert.rejects(store.setOption('targetTypes', value), /有效且不重复的类型数组/u)
  }
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, ['reasoning'])
  assert.deepEqual(storage.settings.targetTypes, ['reasoning'])
  assert.equal((await store.claimPassage('unselected', 'command')).kind, 'empty')
  assert.equal(storage.reads, 0)
  store.dispose()
})

test('hydration normalizes stored type arrays without resurrecting the old field', async () => {
  const storage = new MemoryStorage({ settings: { targetTypes: ['command', 'command', 'unknown', 'read-file'], targetType: 'reasoning' } })
  const store = new NovelStore(storage)
  await store.ready
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, ['command', 'read-file'])
  assert.equal(Object.hasOwn(store.getSettingsSnapshot(), 'targetType'), false)
  await store.setOption('mainTitle', '工具')
  assert.deepEqual(storage.settings.targetTypes, ['command', 'read-file'])
  assert.equal(Object.hasOwn(storage.settings, 'targetType'), false)
  store.dispose()
})

for (const boundary of ['getSegment', 'updateBook']) {
  test(`deselecting a type cancels its pending ${boundary} but retains its ready passage`, async () => {
    const { store, storage } = makeStore()
    await store.ready
    await store.setOption('targetTypes', ['reasoning', 'command'])
    const ready = await store.claimPassage('command:cached', 'command')
    const gate = gateNextCall(storage, boundary)
    const reading = store.claimPassage('command:pending', 'command')
    await gate.entered
    const deselecting = store.setOption('targetTypes', ['reasoning'])
    assert.equal(store.getPassageStatus('book-a', 'command:pending').kind, 'empty')
    assert.strictEqual(store.getPassageStatus('book-a', 'command:cached'), ready)
    gate.release()
    assert.equal((await reading).kind, 'empty')
    await deselecting
    assert.equal(storage.books.get('book-a').progress, 1)
    assert.equal((await store.claimPassage('command:new', 'command')).kind, 'empty')
    await store.setOption('targetTypes', ['command'])
    assert.strictEqual(await store.claimPassage('command:cached', 'command'), ready)
    assert.equal((await store.claimPassage('command:pending', 'command')).passage.text, 'B')
    store.dispose()
  })
}

test('failed deselection persistence cancels the in-flight claim and allows a clean retry', async () => {
  const { store, storage } = makeStore()
  await store.ready
  await store.setOption('targetTypes', ['command'])
  const gate = gateNextCall(storage, 'updateBook')
  const reading = store.claimPassage('command:pending', 'command')
  await gate.entered
  storage.saveSettings = async () => { throw new Error('settings quota failure') }
  const rejected = assert.rejects(store.setOption('targetTypes', []), /settings quota failure/u)
  gate.release()
  assert.equal((await reading).kind, 'empty')
  await rejected
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, ['command'])
  assert.equal(store.getPassageStatus('book-a', 'command:pending').kind, 'empty')
  assert.equal(storage.books.get('book-a').progress, 0)
  assert.equal((await store.claimPassage('command:pending', 'command')).passage.text, 'A')
  store.dispose()
})

test('failed canceled-progress restoration reports the error and a later write retries hydration', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'updateBook')
  const reading = store.claimPassage('pending')
  await gate.entered
  storage.updateBook = async () => { throw new Error('restore quota failure') }
  const errors = []
  const stop = store.subscribe(() => { const error = store.getSnapshot().error; if (error) errors.push(error) })
  // 意图在入队时就取消了这次读取，随后排队中的设置写入在自愈后完成。
  const disabling = store.setOption('enabled', false).catch(error => error)
  gate.release()
  const failed = await reading
  assert.equal(failed.kind, 'error')
  assert.match(failed.message, /restore quota failure/u)
  assert.match(errors.join('\n'), /恢复失败.*restore quota failure/u)
  assert.equal(store.getPassageStatus('book-a', 'pending').kind, 'empty')
  await disabling
  stop()
  assert.equal(store.getSettingsSnapshot().enabled, false)
  // 书库本身仍可读：写入前重试 hydrate 成功即自愈，不必刷新页面。
  assert.equal(store.getSnapshot().error, null)
  await store.setOption('mainTitle', '恢复后写入')
  assert.equal(storage.settings.mainTitle, '恢复后写入')
  store.dispose()
})

test('a claim queued behind deselection never reads even with the new generation', async () => {
  const { store, storage } = makeStore()
  await store.ready
  const gate = gateNextCall(storage, 'saveSettings')
  const deselecting = store.setOption('targetTypes', [])
  await gate.entered
  const reading = store.claimPassage('queued')
  gate.release()
  await deselecting
  assert.equal((await reading).kind, 'empty')
  assert.equal(storage.reads, 0)
  assert.equal(storage.books.get('book-a').progress, 0)
  store.dispose()
})

test('end of book does not wrap and target settings contain no passage binding', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  assert.equal((await store.claimPassage('B')).passage.text, 'B')
  assert.equal((await store.claimPassage('C')).passage.text, 'C')
  const ended = await store.claimPassage('D')
  assert.equal(ended.kind, 'end')
  assert.equal(storage.books.get('book-a').progress, 3)
  assert.equal(storage.reads, 3)
  assert.deepEqual(store.getSettingsSnapshot().targetTypes, ['reasoning'])
  assert.equal(Object.hasOwn(store.getSettingsSnapshot(), 'targetType'), false)
  assert.equal(Object.hasOwn(store.getSettingsSnapshot(), 'targets'), false)
  assert.equal(Object.hasOwn(storage.settings, 'targets'), false)
})

test('续读设置默认开启、按布尔归一化，未知设置项仍被拒绝', async () => {
  const { store } = makeStore()
  await store.ready
  assert.equal(store.getSettingsSnapshot().continueOnReopen, true)
  await store.setOption('continueOnReopen', 0)
  assert.equal(store.getSettingsSnapshot().continueOnReopen, false)
  await store.setOption('continueOnReopen', 'yes')
  assert.equal(store.getSettingsSnapshot().continueOnReopen, true)
  await assert.rejects(() => store.setOption('unknown', true), /未知设置项/u)
  store.dispose()
})

test('claimPassage 保留该区域已读段，continuePassage 才在同一区域推进', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  assert.equal((await store.claimPassage('A')).passage.text, 'A', '重复展开仍显示这一页')
  assert.equal((await store.continuePassage('A')).passage.text, 'B')
  assert.equal(storage.books.get('book-a').progress, 2)
  assert.equal((await store.claimPassage('A')).passage.text, 'B', '关闭续读后显示该区域最后读到的段落')
  assert.equal((await store.continuePassage('A')).passage.text, 'C')
  assert.equal(storage.books.get('book-a').progress, 3)
  assert.equal((await store.continuePassage('A')).kind, 'end')
  assert.equal((await store.continuePassage('A')).kind, 'end', '读完后不再推进')
  store.dispose()
})

test('翻页时上一页正文留到新段落就绪，不会先闪一帧「正在读取」', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  let during = null
  const original = storage.getSegment.bind(storage)
  storage.getSegment = async (...args) => {
    during = store.getPassageStatus('book-a', 'A')
    return original(...args)
  }
  const next = await store.continuePassage('A')
  assert.equal(during.kind, 'ready', '读盘期间框里还是上一页，不换成占位文字')
  assert.equal(during.passage.text, 'A')
  assert.equal(next.passage.text, 'B')
  storage.getSegment = original
  store.dispose()
})

test('continuePassage 对未读区域等同首次读取，并遵守停读与切书', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.continuePassage('A')).passage.text, 'A')
  await store.setOption('enabled', false)
  assert.equal((await store.continuePassage('A')).kind, 'empty')
  assert.equal(storage.books.get('book-a').progress, 1, '停读后续读不再推进进度')
  await store.setOption('enabled', true)
  await store.selectBook('book-b')
  assert.equal((await store.continuePassage('A')).passage.text, 'X', '切书后从新书自己的进度续读')
  store.dispose()
})

test('按段模式的上一段：进度跟着退回，第一段处不越界', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('A')).index, 0)
  assert.equal((await store.continuePassage('A')).index, 1)
  assert.equal(storage.books.get('book-a').progress, 2)

  const back = await store.previousPassage('A')
  assert.equal(back.kind, 'ready')
  assert.equal(back.index, 0)
  assert.equal(back.mode, 'segment')
  assert.equal(back.passage.text, 'A')
  assert.equal(storage.books.get('book-a').progress, 1, '下一段从刚才回退到的位置继续')

  const clamped = await store.previousPassage('A')
  assert.equal(clamped.index, 0)
  assert.equal(clamped.passage.text, 'A')
  assert.equal(storage.books.get('book-a').progress, 1)
  store.dispose()
})

test('读完之后还能用上一段找回最后一段', async () => {
  const { store, storage } = makeStore()
  await store.ready
  await store.claimPassage('A')
  await store.continuePassage('A')
  await store.continuePassage('A')
  assert.equal((await store.continuePassage('A')).kind, 'end')
  assert.equal(storage.books.get('book-a').progress, 3)
  const back = await store.previousPassage('A')
  assert.equal(back.passage.text, 'C')
  assert.equal(back.index, 2)
  assert.equal(storage.books.get('book-a').progress, 3, '读完状态保持，上一段只移动显示位置')
  store.dispose()
})

test('按章模式一次读一整章，上一章/下一章按章边界移动', async () => {
  const chapters = [
    { text: '一之一。', chapterTitle: '第一章', chapterIndex: 0 },
    { text: '一之二。', chapterTitle: '第一章', chapterIndex: 0 },
    { text: '二之一。', chapterTitle: '第二章', chapterIndex: 1 },
    { text: '二之二。', chapterTitle: '第二章', chapterIndex: 1 },
    { text: '三之一。', chapterTitle: '第三章', chapterIndex: 2 },
  ]
  const storage = new MemoryStorage({
    books: [{ id: 'book-c', title: 'C', format: 'md', segmentCount: 5, progress: 0 }],
    settings: { ...DEFAULT_SETTINGS, currentBookId: 'book-c', readingMode: 'chapter' },
    passages: { 'book-c': chapters },
  })
  const store = new NovelStore(storage)
  await store.ready
  assert.equal(storage.books.get('book-c').chapters.length, 3, '章表由段落推导并写到书上')

  const first = await store.claimPassage('A')
  assert.equal(first.kind, 'ready')
  assert.equal(first.mode, 'chapter')
  assert.equal(first.index, 0)
  assert.equal(first.end, 2)
  assert.equal(first.chapterIndex, 0)
  assert.equal(first.passage.chapterTitle, '第一章')
  assert.equal(first.passage.text, '一之一。\n\n一之二。')
  assert.equal(storage.books.get('book-c').progress, 2, '读完一章把进度推到章尾')

  const second = await store.continuePassage('A')
  assert.equal(second.index, 2)
  assert.equal(second.end, 4)
  assert.equal(second.chapterIndex, 1)
  assert.equal(second.passage.text, '二之一。\n\n二之二。')
  assert.equal(storage.books.get('book-c').progress, 4)

  const back = await store.previousPassage('A')
  assert.equal(back.index, 0)
  assert.equal(back.chapterIndex, 0)
  assert.equal(back.passage.chapterTitle, '第一章')
  assert.equal(storage.books.get('book-c').progress, 2)

  await store.continuePassage('A')
  await store.continuePassage('A')
  assert.equal((await store.continuePassage('A')).kind, 'end')
  const lastBack = await store.previousPassage('A')
  assert.equal(lastBack.chapterIndex, 2)
  assert.equal(lastBack.passage.text, '三之一。')
  store.dispose()
})

test('切换阅读模式会作废已显示的片段，并从当前进度按新模式重读', async () => {
  const { store, storage } = makeStore()
  await store.ready
  assert.equal((await store.claimPassage('A')).passage.text, 'A')
  assert.equal(store.getPassageStatus('book-a', 'A').kind, 'ready')

  await store.setOption('readingMode', 'chapter')
  assert.equal(store.getSettingsSnapshot().readingMode, 'chapter')
  assert.equal(store.getPassageStatus('book-a', 'A').kind, 'empty', '旧模式的片段不再复用')
  assert.equal(storage.books.get('book-a').progress, 1, '切换模式不改进度')

  const chapter = await store.claimPassage('A')
  assert.equal(chapter.mode, 'chapter')
  assert.equal(chapter.index, 0, '从当前进度所在段落到所在章的章首')
  assert.equal(chapter.end, 3)
  store.dispose()
})
