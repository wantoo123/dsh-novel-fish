import { chaptersFromSegments } from '../../src/segments.js'
import { settingsPatch } from '../../src/settings-data.js'

export class MemoryStorage {
  constructor({ books = [], settings = {}, passages = {}, delayReads = 0 } = {}) {
    this.settings = { ...settings }
    this.passages = new Map()
    this.delayReads = delayReads
    this.failNextRead = false
    this.reads = 0
    for (const [bookId, segments] of Object.entries(passages)) {
      segments.forEach((segment, index) => this.passages.set(`${bookId}:${index}`, { ...segment }))
    }
    // 书上的 chapters 在写入时定型（与真实存储一致），读取时不再改动记录。
    this.books = new Map(books.map(book => [book.id, this.#withChapters(book)]))
  }

  async load() {
    return { books: [...this.books.values()].map(book => ({ ...book })), settings: { ...this.settings } }
  }

  /** 与真实存储一致：书上的 chapters 由段落推导；缺省时按已存段落补齐。 */
  #withChapters(book) {
    if (Array.isArray(book.chapters) && book.chapters.length) return { ...book }
    const segments = []
    for (const [key, segment] of this.passages) {
      if (!key.startsWith(`${book.id}:`)) continue
      segments[Number(key.slice(book.id.length + 1))] = segment
    }
    return { ...book, chapters: chaptersFromSegments(segments.filter(Boolean)) }
  }

  async saveSettings(patch) {
    this.settings = settingsPatch({ ...this.settings, ...patch })
    return { ...this.settings }
  }

  async addBook(book, segments, { selectIfEmpty = false } = {}) {
    if (selectIfEmpty && !this.settings.currentBookId) this.settings.currentBookId = book.id
    this.books.set(book.id, { ...book, chapters: book.chapters ?? chaptersFromSegments(segments) })
    segments.forEach((segment, index) => this.passages.set(`${book.id}:${index}`, { ...segment }))
  }

  async updateBook(book, { expectedRevision, targetType } = {}) {
    const existing = this.books.get(book.id)
    if (!existing || (expectedRevision !== undefined && (existing.revision ?? 0) !== expectedRevision)) return null
    if (targetType && (this.settings.currentBookId !== book.id || this.settings.enabled === false
      || !(this.settings.targetTypes ?? ['reasoning']).includes(targetType))) return null
    const updated = expectedRevision === undefined ? book : { ...book, revision: (existing.revision ?? 0) + 1 }
    this.books.set(book.id, { ...updated })
    return updated
  }

  async getSegment(bookId, index) {
    this.reads += 1
    if (this.delayReads) await new Promise(resolve => setTimeout(resolve, this.delayReads))
    if (this.failNextRead) {
      this.failNextRead = false
      throw new Error('synthetic storage failure')
    }
    const segment = this.passages.get(`${bookId}:${index}`)
    return segment ? { ...segment } : null
  }

  async getChapterSegments(bookId, chapterIndex) {
    this.reads += 1
    if (this.delayReads) await new Promise(resolve => setTimeout(resolve, this.delayReads))
    if (this.failNextRead) {
      this.failNextRead = false
      throw new Error('synthetic storage failure')
    }
    const segments = []
    for (const [key, segment] of this.passages) {
      if (!key.startsWith(`${bookId}:`)) continue
      // 与 chaptersFromSegments 的兜底一致：缺省 chapterIndex 归入第 0 章。
      if ((segment.chapterIndex ?? 0) !== chapterIndex) continue
      segments.push({ position: Number(key.slice(bookId.length + 1)), segment: { ...segment } })
    }
    return segments.sort((left, right) => left.position - right.position).map(item => item.segment)
  }

  async deleteBook(bookId) {
    this.books.delete(bookId)
    if (this.settings.currentBookId === bookId) this.settings.currentBookId = this.books.keys().next().value ?? null
    for (const key of this.passages.keys()) if (key.startsWith(`${bookId}:`)) this.passages.delete(key)
  }

  close() {}
}
