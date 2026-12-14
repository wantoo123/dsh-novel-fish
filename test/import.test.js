import test from 'node:test'
import assert from 'node:assert/strict'
import { NovelStore, maxImportBytes } from '../src/store.js'
import { MemoryStorage } from './helpers/memory-storage.js'

function bytesFile(name, bytes) {
  const buffer = Uint8Array.from(bytes).buffer
  return { name, arrayBuffer: async () => buffer, text: async () => { throw new Error('must decode original bytes') } }
}

function textFile(name, text) {
  return bytesFile(name, new TextEncoder().encode(text))
}

function utf16Bytes(text, bigEndian = false) {
  const bytes = bigEndian ? [0xfe, 0xff] : [0xff, 0xfe]
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    bytes.push(...(bigEndian ? [code >> 8, code & 0xff] : [code & 0xff, code >> 8]))
  }
  return bytes
}

test('TXT and Markdown file imports produce readable stored passages', async () => {
  const storage = new MemoryStorage()
  const store = new NovelStore(storage)
  await store.ready
  try {
    const txt = await store.importFile(textFile('novel.txt', '第一章 初见\n\nTXT 正文。'))
    const md = await store.importFile(textFile('novel.md', '# Markdown Chapter\n\nMarkdown body.'))
    assert.equal(txt.format, 'txt')
    assert.equal(md.format, 'md')
    assert.equal((await storage.getSegment(txt.id, 0)).text, 'TXT 正文。')
    assert.equal((await storage.getSegment(md.id, 0)).chapterTitle, 'Markdown Chapter')
    assert.equal(store.getSettingsSnapshot().currentBookId, txt.id)
    assert.equal(typeof store.importPastedText, 'undefined', '粘贴能力已删除，而非只隐藏入口')
  } finally {
    store.dispose()
  }
})

for (const extension of ['txt', 'md']) {
  for (const [encoding, encode] of [
    ['UTF-8 BOM', text => [0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]],
    ['UTF-16LE BOM', text => utf16Bytes(text)],
    ['UTF-16BE BOM', text => utf16Bytes(text, true)],
  ]) {
    test(`${extension} imports decode ${encoding} from the original bytes`, async () => {
      const storage = new MemoryStorage()
      const store = new NovelStore(storage)
      await store.ready
      try {
        const heading = extension === 'md' ? '# 初见' : '第一章 初见'
        const book = await store.importFile(bytesFile(`novel.${extension}`, encode(`${heading}\n\n正文包含中文和emoji😀。`)))
        const segment = await storage.getSegment(book.id, 0)
        assert.equal(segment.text, '正文包含中文和emoji😀。')
        assert.equal(segment.chapterTitle, extension === 'md' ? '初见' : '第一章 初见')
        assert.equal(segment.text.includes('�'), false)
      } finally {
        store.dispose()
      }
    })
  }
}

for (const extension of ['txt', 'md']) {
  test(`GBK ${extension} bytes decode as GB18030 and import like any other text`, async () => {
    const storage = new MemoryStorage()
    const store = new NovelStore(storage)
    await store.ready
    try {
      const existing = await store.importFile(textFile('existing.txt', '原来的正文。'))
      // GBK encoding of 中文, deliberately not valid UTF-8.
      const imported = await store.importFile(bytesFile(`novel.${extension}`, [0xd6, 0xd0, 0xce, 0xc4]))
      assert.equal(imported.format, extension)
      assert.equal(storage.books.size, 2)
      assert.equal(store.getSettingsSnapshot().currentBookId, existing.id, '已有选书时导入不打断当前阅读')
      assert.equal((await storage.getSegment(imported.id, 0)).text, '中文')
      assert.equal((await storage.getSegment(existing.id, 0)).text, '原来的正文。', '原有书不受影响')
    } finally {
      store.dispose()
    }
  })
}

test('a malformed UTF-16 import does not create an empty or corrupted book', async () => {
  const storage = new MemoryStorage()
  const store = new NovelStore(storage)
  await store.ready
  await assert.rejects(store.importFile(bytesFile('broken.txt', [0xff, 0xfe, 0x2d])), /编码|UTF/u)
  assert.equal(storage.books.size, 0)
  assert.equal(store.getSettingsSnapshot().currentBookId, null)
  store.dispose()
})

test('unsupported file extensions fail clearly', async () => {
  const store = new NovelStore(new MemoryStorage())
  await store.ready
  await assert.rejects(store.importFile(textFile('novel.pdf', 'not supported')), /只支持 EPUB、TXT、MD/u)
  store.dispose()
})

test('an oversized text file is rejected before its bytes are read', async () => {
  const storage = new MemoryStorage()
  const store = new NovelStore(storage)
  await store.ready
  let reads = 0
  const huge = { name: 'huge.txt', size: maxImportBytes('txt') + 1, arrayBuffer: async () => { reads += 1; return new ArrayBuffer(0) } }
  await assert.rejects(store.importFile(huge), /TXT \/ MD 文件不能超过 20 MiB/u)
  assert.equal(reads, 0, 'must reject on the reported size, not after buffering the file')
  assert.equal(storage.books.size, 0)
  store.dispose()
})

test('text imports up to 20 MiB and EPUB up to 8 MiB pass the size gate', async () => {
  assert.equal(maxImportBytes('txt'), 20 * 1024 * 1024)
  assert.equal(maxImportBytes('md'), 20 * 1024 * 1024)
  assert.equal(maxImportBytes('epub'), 8 * 1024 * 1024)
  const store = new NovelStore(new MemoryStorage())
  await store.ready
  const limits = { 'limit.txt': 20, 'limit.epub': 8 }
  for (const [name, mib] of Object.entries(limits)) {
    let reads = 0
    // 恰好等于上限的文件必须进入读取；空正文随后按正常解析错误失败，而不是体积错误。
    const file = { name, size: mib * 1024 * 1024, arrayBuffer: async () => { reads += 1; return new ArrayBuffer(0) } }
    await assert.rejects(store.importFile(file), error => !/不能超过/u.test(error.message))
    assert.equal(reads, 1, `${name} must be read when it is not over the limit`)
  }
  store.dispose()
})

test('an oversized EPUB is rejected with its own limit', async () => {
  const store = new NovelStore(new MemoryStorage())
  await store.ready
  let reads = 0
  const huge = { name: 'huge.epub', size: maxImportBytes('epub') + 1, arrayBuffer: async () => { reads += 1; return new ArrayBuffer(0) } }
  await assert.rejects(store.importFile(huge), /EPUB 文件不能超过 8 MiB/u)
  assert.equal(reads, 0)
  store.dispose()
})
