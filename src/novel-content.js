// 小说只作为纯文本呈现，不交给 Markdown / 数学 / 自动链接解析器。
// 整块（标题、进度、正文、翻页）放在同一个方框里，和原生思考内容区分开。
export const BOX_STYLE = {
  marginTop: '10px',
  padding: '10px 12px 12px',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: '10px',
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
}
export const HEADER_STYLE = {
  display: 'flex',
  alignItems: 'baseline',
  gap: '8px',
  flexWrap: 'wrap',
}
export const TITLE_STYLE = {
  fontSize: '12px',
  fontWeight: '600',
  color: 'var(--dsw-alias-label-secondary)',
}
export const CHAPTER_STYLE = {
  fontSize: '12px',
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: '60%',
}
export const META_STYLE = {
  marginLeft: 'auto',
  fontSize: '11px',
  color: 'var(--dsw-alias-label-tertiary)',
  fontVariantNumeric: 'tabular-nums',
}
export const CONTROL_STYLE = {
  appearance: 'none',
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  font: 'inherit',
  fontSize: '12px',
  lineHeight: '1.2',
  padding: '3px 8px',
  borderRadius: '999px',
  cursor: 'pointer',
}
// 按段阅读：高度跟正文走，上限是窗口的 70%，窗口越大一页能放下的行越多。
export const PASSAGE_STYLE = {
  fontSize: 'var(--dsh-content-font-size-secondary, 14px)',
  lineHeight: '1.8',
  color: 'var(--dsw-alias-label-secondary)',
  maxHeight: '70vh',
  overflowY: 'auto',
  scrollbarGutter: 'stable',
}
// 按章阅读：整章远长于一段，若沿用 70vh 会占掉大半屏、把对话挤走。这里按「一段的高度」
// 取 22em（约 11–14 行）再与 60vh 取小，短窗口自动收紧；超出部分在框内上下滚动。
export const CHAPTER_PASSAGE_STYLE = {
  ...PASSAGE_STYLE,
  maxHeight: 'min(60vh, 22em)',
}
/** 章节数量来自书表；旧记录没有 chapters 时按段兜底。 */
function chapterTotal(book) {
  return Array.isArray(book?.chapters) && book.chapters.length ? book.chapters.length : 0
}

/**
 * 阅读框的展示模型：书名、章节、进度、正文和翻页按钮一起返回，
 * 避免各处各自拼文案。status 来自 store；book 是当前书籍快照（可能为空）。
 */
export function novelContent(status, book, t) {
  const title = book?.title || t('chat.novel')
  const chapterMode = status.mode === 'chapter'
  if (status.kind === 'ready') {
    const total = book?.segmentCount ?? 0
    const chapters = chapterTotal(book)
    const position = Number.isSafeInteger(status.chapterIndex) ? status.chapterIndex + 1 : 0
    const meta = chapterMode && chapters
      ? t('chat.chapterProgress', { index: position, total: chapters,
        percent: Math.round(position / chapters * 100) })
      : t('chat.progress', { index: status.index + 1, total })
    return {
      label: title,
      chapter: status.passage.chapterTitle || '',
      meta,
      text: status.passage.text,
      index: status.index + 1,
      mode: chapterMode ? 'chapter' : 'segment',
      canPrevious: chapterMode ? status.chapterIndex > 0 : status.index > 0,
      canContinue: true,
      prevLabel: chapterMode ? t('chat.prevChapter') : t('chat.prev'),
      nextLabel: chapterMode ? t('chat.nextChapter') : t('chat.next'),
    }
  }
  const message = status.kind === 'loading' ? 'chat.loading' : status.kind === 'end' ? 'chat.end'
    : status.kind === 'error' ? 'chat.readError' : book ? 'chat.switchHint' : 'chat.noBook'
  const chapters = chapterTotal(book)
  return {
    label: title,
    chapter: '',
    meta: status.kind === 'end' && book
      ? chapterMode && chapters
        ? t('chat.chapterProgress', { index: chapters, total: chapters, percent: 100 })
        : t('chat.progress', { index: book.segmentCount, total: book.segmentCount })
      : '',
    text: t(message),
    role: status.kind === 'error' ? 'alert' : 'status',
    // 读完之后仍可回退到上一段/上一章，找回刚才读的位置。
    canPrevious: status.kind === 'end' && Boolean(book) && (book.segmentCount ?? 0) > 0,
    canContinue: false,
    prevLabel: chapterMode ? t('chat.prevChapter') : t('chat.prev'),
    nextLabel: chapterMode ? t('chat.nextChapter') : t('chat.next'),
  }
}
