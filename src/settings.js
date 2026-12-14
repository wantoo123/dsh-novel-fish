import { TARGET_TYPES } from './store.js'
import { chapterForIndex } from './segments.js'

const TYPE_LABELS = { reasoning: 'typeReasoning', 'tool-call': 'typeToolCall', 'read-file': 'typeReadFile', command: 'typeCommand', 'file-search': 'typeFileSearch' }
const MAIN_TITLES = ['', '思考', '分析', '检查', 'Thinking']
const EXTRA_TITLES = ['', 'Checking project structure', 'Analyzing the request', 'Reviewing implementation', 'Verifying results']
// 章节菜单一次渲染全部条目：短书用它按章名挑，长书（章表可能上万条）改用章序号输入。
const CHAPTER_MENU_LIMIT = 300

/** 章表存在时按章显示进度与章节选择；旧书没有章表时仍按段。 */
function chaptersOf(book) {
  if (!Array.isArray(book?.chapters)) return []
  return book.chapters
    .filter(chapter => Number.isSafeInteger(chapter?.start) && chapter.start >= 0)
    .map(chapter => ({ ...chapter,
      count: Number.isSafeInteger(chapter.count) && chapter.count > 0 ? chapter.count : 1 }))
}

/** 段号落在哪一章，以及按段计的百分比；已读完时停在最后一章。 */
function chapterSummary(book, chapters) {
  const total = chapters.length
  const segmentCount = Number.isSafeInteger(book.segmentCount) ? book.segmentCount : 0
  const progress = Math.min(Math.max(Number.isInteger(book.progress) ? book.progress : 0, 0), segmentCount)
  const percent = segmentCount > 0 ? Math.round(progress / segmentCount * 100) : 0
  if (progress >= segmentCount) return { index: total, total, percent }
  const chapter = chapterForIndex(chapters, progress) ?? chapters[0]
  return { index: chapters.indexOf(chapter) + 1, total, percent }
}

/** 下一次展开会读的那一章：它就是游标所在章节，读完时停在最后一章。 */
function chapterAtProgress(book, chapters) {
  const segmentCount = Number.isSafeInteger(book.segmentCount) ? book.segmentCount : 0
  const progress = Math.min(Math.max(Number.isInteger(book.progress) ? book.progress : 0, 0), segmentCount)
  if (progress >= segmentCount) return chapters.at(-1) ?? null
  return chapterForIndex(chapters, progress) ?? chapters[0] ?? null
}

/** 菜单项：「第 N 章 · 章名」；没有章名的章只显示序号。 */
function chapterLabel(chapter, index, t) {
  const number = t('settings.chapterNumber', { index: index + 1 })
  const title = typeof chapter?.title === 'string' ? chapter.title.trim() : ''
  return title ? `${number} · ${title}` : number
}

// Only layout belongs to the plugin. Controls, menus, focus and dialogs belong to DSH.
const STYLES = `
.novel-fish-settings{display:flex;flex-direction:column;gap:24px;min-width:0;font-size:14px;line-height:1.6;color:var(--dsw-alias-label-primary)}
.novel-fish-settings .novel-fish-section{display:flex;flex-direction:column;gap:16px;min-width:0}
.novel-fish-settings .novel-fish-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}
.novel-fish-settings h3{margin:0;font:inherit;font-weight:600}
.novel-fish-settings .novel-fish-field{display:flex;flex-direction:column;gap:8px;min-width:0}
.novel-fish-settings .novel-fish-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:16px}
.novel-fish-settings .novel-fish-select,.novel-fish-settings .novel-fish-input{display:flex;width:100%;min-width:0}
.novel-fish-settings .novel-fish-select-button{width:100%;justify-content:space-between;gap:12px;text-align:start}
.novel-fish-settings .novel-fish-selection{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.novel-fish-settings .novel-fish-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.6}
.novel-fish-settings .novel-fish-error{color:var(--dsw-alias-state-error-primary)}
.novel-fish-settings .novel-fish-progress{width:100%;height:4px;border:0;border-radius:4px;overflow:hidden;accent-color:var(--dsw-alias-label-secondary);appearance:none}
.novel-fish-progress::-webkit-progress-bar{background:var(--dsw-alias-border-l2)}
.novel-fish-progress::-webkit-progress-value{background:var(--dsw-alias-label-secondary)}
.novel-fish-progress::-moz-progress-bar{background:var(--dsw-alias-label-secondary)}
.novel-fish-book-info{display:flex;flex-direction:column;gap:20px;max-height:60vh;overflow-y:auto;font-size:13px;line-height:1.6}
.novel-fish-book-info .novel-fish-field{display:flex;flex-direction:column;gap:4px}
.novel-fish-book-info p{margin:0}
`

/** Embedded in this bundle's official configuration slot; never a reading page. */
export function createSettingsRow(React, { Switch, Button, Input, Menu, Modal, IconChevronDownOutlineRegular }) {
  const h = React.createElement

  function SelectMenu({ label, summary, value, items, disabled, onChange, marker, multiple = false, footer }) {
    const [open, setOpen] = React.useState(false)
    const selection = multiple ? summary : items.find(item => item.id === value)?.label ?? label
    return h(Menu, {
      open, onClose: () => setOpen(false), portal: true, autoFocus: true,
      className: 'novel-fish-select',
      items: items.map(item => ({ ...item, disabled: disabled || item.disabled })),
      footer: footer?.map(item => ({ ...item, disabled })),
      ...(multiple ? { selectedIds: value } : { selectedId: value }),
      onSelect: id => {
        if (disabled) return
        if (!multiple) setOpen(false)
        onChange(id)
      },
      anchor: h(Button, {
        variant: 'outline', disabled, className: 'novel-fish-select-button',
        'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': open,
        ...marker, onClick: () => { if (!disabled) setOpen(current => !current) },
      }, h('span', { className: 'novel-fish-selection' }, selection), h(IconChevronDownOutlineRegular, { size: 16 })),
    })
  }

  // 自由标题每按一次键都落盘，会让设置订阅把整段对话重扫一遍。合并成一次尾部
  // 提交（停止输入 300ms、失焦或卸载时），输入框本身仍是非受控的，不会被
  // 异步落盘的旧快照回退。
  const TITLE_COMMIT_DELAY = 300

  function PresetField({ t, label, value, choices, disabled, onChange, testId }) {
    const [custom, setCustom] = React.useState(!choices.includes(value))
    const showCustom = custom || !choices.includes(value)
    const pending = React.useRef(null)
    const timer = React.useRef(null)
    const saved = React.useRef(value)
    saved.current = value
    const change = React.useRef(onChange)
    change.current = onChange
    const flush = React.useCallback(() => {
      if (timer.current !== null) { clearTimeout(timer.current); timer.current = null }
      const next = pending.current
      pending.current = null
      if (next === null || next === saved.current) return
      void change.current(next)
    }, [])
    const queue = event => {
      pending.current = event.currentTarget.value
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = setTimeout(() => { timer.current = null; flush() }, TITLE_COMMIT_DELAY)
    }
    React.useEffect(() => () => {
      if (timer.current === null) return
      clearTimeout(timer.current)
      timer.current = null
      const next = pending.current
      pending.current = null
      if (next !== null && next !== saved.current) void change.current(next)
    }, [])
    return h('div', { className: 'novel-fish-field' },
      h('span', null, label),
      h(SelectMenu, {
        label, value: showCustom ? '__custom' : value, disabled,
        marker: { 'data-novel-preset': testId },
        items: [...choices.map(choice => ({ id: choice, label: choice || t(testId === 'title' ? 'settings.nativeTitle' : 'settings.noExtra') })), { id: '__custom', label: t('settings.custom') }],
        onChange: next => {
          if (next === '__custom') setCustom(true)
          else void onChange(next).then(savedValue => { if (savedValue) setCustom(false) })
        },
      }),
      showCustom ? h(Input, {
        className: 'novel-fish-input', defaultValue: value, disabled,
        'aria-label': t('settings.customField', { label }), [`data-novel-${testId}`]: true,
        onChange: queue, onBlur: flush,
      }) : null,
    )
  }

  function SettingsRow({ t, useNovelState, useNovelUi, onSetOption, onSetNotice, onSelectBook, onDeleteBook, onImportFile, onSetProgress, onExportBackup, onReadBackup, onRestoreBackup, sampleBooks = [] }) {
    const state = useNovelState(value => value)
    const ui = useNovelUi(value => value)
    const [busy, setBusy] = React.useState(false)
    const [savingTypes, setSavingTypes] = React.useState(false)
    const [savingEnabled, setSavingEnabled] = React.useState(false)
    const [savingContinue, setSavingContinue] = React.useState(false)
    const [savingMode, setSavingMode] = React.useState(false)
    const [removeBook, setRemoveBook] = React.useState(null)
    const [removeError, setRemoveError] = React.useState(null)
    const [bookInfoOpen, setBookInfoOpen] = React.useState(false)
    const [importedBook, setImportedBook] = React.useState(null)
    const [jumpBook, setJumpBook] = React.useState(null)
    const [nextPassage, setNextPassage] = React.useState('1')
    const [nextChapter, setNextChapter] = React.useState('')
    const [pendingBackup, setPendingBackup] = React.useState(null)
    const [dialogError, setDialogError] = React.useState(null)
    const backupInput = React.useRef(null)
    const libraryAction = React.useRef(false)
    const enabling = React.useRef(false)
    const continuing = React.useRef(false)
    const changingTypes = React.useRef(false)
    const changingMode = React.useRef(false)
    const importing = React.useRef(false)
    const removing = React.useRef(false)
    const fileInput = React.useRef(null)
    const selectedBook = state.books.find(book => book.id === state.settings.currentBookId)
    const chapterMode = state.settings.readingMode === 'chapter'
    const selectedChapters = chaptersOf(selectedBook)
    // 按章阅读且这本书带章表时，进度对话框换成章节选择；旧书没有章表时仍按段。
    const chapterPicker = chapterMode && selectedChapters.length > 0
    // 对话框以打开时的书为准：期间切换当前书籍也不会把章节落到别的书上。
    const jumpChapters = chaptersOf(jumpBook)
    const jumpPicker = chapterMode && jumpChapters.length > 0
    const disabled = busy || !state.hydrated || Boolean(state.error)
    const perform = async action => {
      try { await action(); return true }
      catch (error) { onSetNotice(t('settings.actionError', { message: errorMessage(error) })); return false }
    }
    const setEnabled = async enabled => {
      if (disabled || enabling.current) return
      enabling.current = true
      setSavingEnabled(true)
      try { await perform(() => onSetOption('enabled', enabled)) }
      finally { enabling.current = false; setSavingEnabled(false) }
    }
    const setContinue = async enabled => {
      if (disabled || continuing.current) return
      continuing.current = true
      setSavingContinue(true)
      try { await perform(() => onSetOption('continueOnReopen', enabled)) }
      finally { continuing.current = false; setSavingContinue(false) }
    }
    const setTypes = async types => {
      if (disabled || changingTypes.current) return
      changingTypes.current = true
      setSavingTypes(true)
      try { await perform(() => onSetOption('targetTypes', types)) }
      finally { changingTypes.current = false; setSavingTypes(false) }
    }
    const setMode = async mode => {
      if (disabled || changingMode.current || mode === state.settings.readingMode) return
      changingMode.current = true
      setSavingMode(true)
      try { await perform(() => onSetOption('readingMode', mode)) }
      finally { changingMode.current = false; setSavingMode(false) }
    }
    const importFile = async event => {
      const input = event.currentTarget
      const file = input.files?.[0]
      if (!file || disabled || importing.current) return
      importing.current = true
      setBusy(true)
      onSetNotice(t('settings.importing'))
      try {
        const book = await onImportFile(file)
        onSetNotice(t('settings.importDone', { count: book.segmentCount }))
        setImportedBook(book)
      } catch (error) {
        onSetNotice(t('settings.importError', { message: errorMessage(error) }))
      } finally {
        input.value = ''
        importing.current = false
        setBusy(false)
      }
    }
    const closeRemove = () => { if (!removing.current) setRemoveBook(null) }
    const confirmRemove = async () => {
      if (!removeBook || disabled || removing.current) return
      removing.current = true
      setRemoveError(null)
      setBusy(true)
      try { await onDeleteBook(removeBook.id); setRemoveBook(null) }
      catch (error) { setRemoveError(t('settings.actionError', { message: errorMessage(error) })) }
      finally { removing.current = false; setBusy(false) }
    }

    const runLibraryAction = async action => {
      if (disabled || libraryAction.current) return
      libraryAction.current = true
      setBusy(true)
      setDialogError(null)
      try { await action() }
      catch (error) {
        const message = t('settings.actionError', { message: errorMessage(error) })
        setDialogError(message)
        onSetNotice(message)
      } finally { libraryAction.current = false; setBusy(false) }
    }
    const readBackup = async event => {
      const input = event.currentTarget, file = input.files?.[0]
      if (!file) return
      await runLibraryAction(async () => { setPendingBackup(await onReadBackup(file)) })
      input.value = ''
    }
    const openJump = () => {
      setDialogError(null)
      if (chapterPicker) {
        const chapter = chapterAtProgress(selectedBook, selectedChapters)
        setNextChapter(String(selectedChapters.indexOf(chapter) + 1))
      } else {
        setNextPassage(String(Math.min(selectedBook.progress + 1, selectedBook.segmentCount + 1)))
      }
      setJumpBook(selectedBook)
    }
    // 章序号（1 起）是章节选择的唯一状态：短书用宿主的章节菜单，长书的章表可能上万个，
    // 菜单会一次渲染全部条目，因此改回和「段号」一样的数字输入。
    const selectedChapterIndex = () => {
      const ordinal = Number(nextChapter)
      return Number.isSafeInteger(ordinal) && ordinal >= 1 && ordinal <= jumpChapters.length ? ordinal - 1 : -1
    }
    const backOne = () => {
      if (jumpPicker) {
        const at = selectedChapterIndex()
        setNextChapter(String(at <= 0 ? 1 : at))
      } else setNextPassage(String(Math.max(1, jumpBook.progress)))
    }
    const restart = () => {
      if (jumpPicker) setNextChapter('1')
      else setNextPassage('1')
    }
    const confirmJump = async () => {
      const chapter = jumpPicker ? jumpChapters[selectedChapterIndex()] : null
      if (jumpPicker && !chapter) throw new Error(t('settings.invalidChapter'))
      const next = chapter ? chapter.start : Number(nextPassage)
      if (!jumpPicker && (!Number.isSafeInteger(next) || next < 1 || next > jumpBook.segmentCount + 1)) {
        throw new Error(t('settings.invalidPosition'))
      }
      await onSetProgress(jumpBook.id, chapter ? next : next - 1)
      setJumpBook(null)
      onSetNotice(t('settings.progressUpdated'))
    }

    const jumpChapter = jumpChapters[selectedChapterIndex()] ?? null

    return h('section', { className: 'novel-fish-settings', 'data-novel-settings': true },
      h('style', null, STYLES),
      !state.hydrated && !state.error ? h('div', { role: 'status' }, t('settings.storageLoading')) : null,
      state.error ? h('div', { role: 'alert', className: 'novel-fish-error' }, state.error) : null,
      h('section', { className: 'novel-fish-section' },
        h('div', { className: 'novel-fish-row' },
          h('h3', null, t('settings.books')),
          h(Button, { variant: 'outline', disabled, 'data-novel-import': true, onClick: () => { if (!disabled) fileInput.current?.click() } }, t('settings.importBook')),
        ),
        h('input', { ref: fileInput, hidden: true, type: 'file', accept: '.epub,.txt,.md,application/epub+zip,text/plain,text/markdown', onChange: event => { void importFile(event) }, disabled, 'data-novel-file-input': true }),
        h('div', { className: 'novel-fish-field' },
          h(SelectMenu, {
            label: t('settings.selectBook'), value: state.settings.currentBookId ?? '', disabled,
            marker: { 'data-novel-book-select': true },
            items: [{ id: '', label: t('settings.noBook') }, ...state.books.map(book => ({ id: book.id, label: `${book.title} · ${book.format.toUpperCase()}` }))],
            footer: sampleBooks.length ? [{ id: '__book-info', label: t('settings.bookInfo') }] : undefined,
            onChange: id => {
              if (id === '__book-info') setBookInfoOpen(true)
              else void perform(() => onSelectBook(id))
            },
          }),
          selectedBook ? h('progress', { className: 'novel-fish-progress', value: selectedBook.progress,
            max: selectedBook.segmentCount, 'aria-label': t('settings.readingProgress') }) : null,
        ),
        selectedBook ? h('div', { className: 'novel-fish-row' },
          h('span', { className: 'novel-fish-hint', 'data-novel-progress': true }, chapterPicker
            ? t('settings.chapterProgressValue', chapterSummary(selectedBook, selectedChapters))
            : t('settings.progressValue', { progress: selectedBook.progress, total: selectedBook.segmentCount, percent: Math.round(selectedBook.progress / selectedBook.segmentCount * 100) })),
          h(Button, { variant: 'outline', disabled, 'data-novel-jump': true, onClick: openJump }, t('settings.adjustProgress')),
          h(Button, { variant: 'ghost', disabled, 'data-novel-delete': true, onClick: () => { setRemoveError(null); setRemoveBook(selectedBook) } }, t('settings.deleteBook')),
        ) : h('p', { className: 'novel-fish-hint' }, t('settings.emptyLibrary')),
        importedBook?.id && importedBook.id !== state.settings.currentBookId && state.books.some(book => book.id === importedBook.id)
          ? h(Button, { variant: 'outline', disabled, 'data-novel-switch-imported': true,
            onClick: () => { void perform(() => onSelectBook(importedBook.id)) },
          }, t('settings.switchImported', { title: importedBook.title })) : null,
        h('div', { className: 'novel-fish-row' },
          h(Button, { variant: 'outline', disabled, 'data-novel-export': true,
            onClick: () => { void runLibraryAction(async () => { await onExportBackup(); onSetNotice(t('settings.exportDone')) }) },
          }, t('settings.exportBackup')),
          h(Button, { variant: 'outline', disabled, 'data-novel-restore': true,
            onClick: () => backupInput.current?.click(),
          }, t('settings.restoreBackup')),
        ),
        h('input', { ref: backupInput, hidden: true, type: 'file', accept: '.json,application/json', disabled,
          'data-novel-backup-input': true, onChange: event => { void readBackup(event) } }),
      ),
      h('section', { className: 'novel-fish-section' },
        h('h3', null, t('settings.reading')),
        h('div', { className: 'novel-fish-field' },
          h('span', null, t('settings.readingMode')),
          h(SelectMenu, {
            label: t('settings.readingMode'),
            value: state.settings.readingMode === 'chapter' ? 'chapter' : 'segment',
            disabled: disabled || savingMode,
            marker: { 'data-novel-mode-select': true },
            items: [
              { id: 'segment', label: t('settings.modeSegment') },
              { id: 'chapter', label: t('settings.modeChapter') },
            ],
            onChange: mode => { void setMode(mode) },
          }),
          h('span', { className: 'novel-fish-hint', 'data-novel-mode-hint': true },
            t(state.settings.readingMode === 'chapter' ? 'settings.modeChapterHint' : 'settings.modeSegmentHint')),
        ),
        h('div', { className: 'novel-fish-row' },
          h('span', null, t('settings.enabled')),
          h(Switch, { checked: state.settings.enabled, disabled: disabled || savingEnabled, label: t('settings.enabled'), onChange: enabled => { void setEnabled(enabled) } }),
        ),
        h('div', { className: 'novel-fish-field' },
          h('span', null, t('settings.targetType')),
          h(SelectMenu, {
            label: t('settings.targetType'), summary: t('settings.selectedTypes', { count: state.settings.targetTypes.length, total: TARGET_TYPES.length }),
            value: state.settings.targetTypes, multiple: true, disabled: disabled || savingTypes,
            marker: { 'data-novel-type-select': true },
            items: TARGET_TYPES.map(type => ({ id: type, label: t(`settings.${TYPE_LABELS[type]}`) })),
            footer: [{ id: '__all', label: t(state.settings.targetTypes.length === TARGET_TYPES.length ? 'settings.clearTypes' : 'settings.allTypes') }],
            onChange: type => { void setTypes(type === '__all' ? (state.settings.targetTypes.length === TARGET_TYPES.length ? [] : [...TARGET_TYPES]) : TARGET_TYPES.filter(value => value === type ? !state.settings.targetTypes.includes(type) : state.settings.targetTypes.includes(value))) },
          }),
          h('span', { className: 'novel-fish-hint' }, t('settings.typeHint')),
        ),
        h('div', { className: 'novel-fish-row' },
          h('span', null, t('settings.continueOnReopen')),
          h(Switch, { checked: state.settings.continueOnReopen === true, disabled: disabled || savingContinue, label: t('settings.continueOnReopen'), onChange: enabled => { void setContinue(enabled) } }),
        ),
      ),
      h('section', { className: 'novel-fish-section' },
        h('h3', null, t('settings.appearance')),
        h('div', { key: String(state.hydrated), className: 'novel-fish-grid' },
          [
            ['mainTitle', 'settings.titleMain', 'title', MAIN_TITLES],
            ['extraTitle', 'settings.titleExtra', 'extra', EXTRA_TITLES],
          ].map(([key, label, testId, choices]) => h(PresetField, {
            key, t, label: t(label), value: state.settings[key], choices, disabled, testId,
            onChange: value => perform(() => onSetOption(key, value)),
          })),
        ),
      ),
      ui.notice ? h('div', { role: 'status', 'data-novel-notice': true }, ui.notice) : null,
      jumpBook ? h(Modal, {
        open: true, title: t('settings.adjustProgress'), closeLabel: t('settings.cancel'),
        onClose: () => { if (!busy) setJumpBook(null) },
        description: jumpPicker
          ? t('settings.chapterJumpDescription', { title: jumpBook.title, total: jumpChapters.length, segments: jumpBook.segmentCount })
          : t('settings.jumpDescription', { title: jumpBook.title, total: jumpBook.segmentCount, end: jumpBook.segmentCount + 1 }),
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', disabled: busy, onClick: () => setJumpBook(null) }, t('settings.cancel')),
          h(Button, { variant: 'primary', disabled, 'data-novel-jump-confirm': true,
            onClick: () => { void runLibraryAction(confirmJump) },
          }, t('settings.confirmProgress')),
        ),
      },
        jumpPicker && jumpChapters.length <= CHAPTER_MENU_LIMIT ? h(SelectMenu, {
          label: t('settings.selectChapter'),
          value: jumpChapter ? String(jumpChapters.indexOf(jumpChapter) + 1) : '',
          disabled: busy,
          marker: { 'data-novel-jump-chapter': true },
          items: jumpChapters.map((chapter, index) => ({ id: String(index + 1), label: chapterLabel(chapter, index, t) })),
          onChange: value => setNextChapter(value),
        }) : jumpPicker ? h(Input, { type: 'number', min: 1, max: jumpChapters.length, step: 1, value: nextChapter,
          disabled: busy, 'aria-label': t('settings.selectChapter'), 'data-novel-jump-chapter-input': true,
          onChange: event => setNextChapter(event.currentTarget.value) }) : h(Input, { type: 'number', min: 1, max: jumpBook.segmentCount + 1, step: 1, value: nextPassage,
          disabled: busy, 'aria-label': t('settings.nextPassage'), 'data-novel-jump-input': true,
          onChange: event => setNextPassage(event.currentTarget.value) }),
        jumpPicker && jumpChapter ? h('p', { className: 'novel-fish-hint', 'data-novel-jump-range': true },
          t('settings.chapterRange', { start: jumpChapter.start + 1, end: jumpChapter.start + jumpChapter.count })) : null,
        h('div', { className: 'novel-fish-row' },
          h(Button, { variant: 'ghost', disabled: busy, 'data-novel-back-one': true, onClick: backOne },
            t(jumpPicker ? 'settings.backChapter' : 'settings.backOne')),
          h(Button, { variant: 'ghost', disabled: busy, 'data-novel-restart': true, onClick: restart }, t('settings.restart')),
        ),
        dialogError ? h('p', { role: 'alert' }, dialogError) : null,
      ) : null,
      pendingBackup ? h(Modal, {
        open: true, title: t('settings.restoreBackup'), closeLabel: t('settings.cancel'),
        onClose: () => { if (!busy) setPendingBackup(null) },
        description: t('settings.restoreDescription', { count: pendingBackup.books.length }),
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', disabled: busy, onClick: () => setPendingBackup(null) }, t('settings.cancel')),
          h(Button, { variant: 'primary', disabled, 'data-novel-restore-confirm': true,
            onClick: () => { void runLibraryAction(async () => {
              const result = await onRestoreBackup(pendingBackup)
              setPendingBackup(null)
              onSetNotice(t('settings.restoreDone', result))
            }) },
          }, t('settings.confirmRestore')),
        ),
      }, dialogError ? h('p', { role: 'alert' }, dialogError) : null) : null,
      bookInfoOpen ? h(Modal, {
        open: true, onClose: () => setBookInfoOpen(false), title: t('settings.bookInfo'), closeLabel: t('settings.close'),
      },
      h('div', { className: 'novel-fish-book-info', 'data-novel-book-info': true },
        ...sampleBooks.map(book => h('div', { key: book.id, className: 'novel-fish-field' },
          h('strong', null, book.title),
          h('span', null, `${book.author} · ${book.format.toUpperCase()} · ${book.bytes ? Math.round(book.bytes / 1024) : 0} KB`),
        )),
      )) : null,
      h(Modal, {
        open: Boolean(removeBook), onClose: closeRemove, title: t('settings.deleteBook'), closeLabel: t('settings.cancel'),
        description: removeBook ? t('settings.removeConfirm', { title: removeBook.title }) : '',
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', disabled: busy, onClick: closeRemove }, t('settings.cancel')),
          h(Button, { variant: 'primary', disabled: disabled || !removeBook, 'data-novel-delete-confirm': true, onClick: () => { void confirmRemove() } }, t('settings.confirmDelete')),
        ),
      }, removeError ? h('p', { role: 'alert' }, removeError) : null),
    )
  }

  return React.memo(SettingsRow)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}
