/**
 * The shortcut list is the only place a reader can discover a faster path,
 * so it has to match what the window actually answers.
 *
 * It lives here, rather than inline in Settings, because the keys and the
 * dictionary keys are a pure fact that a test can compare against the
 * handlers and the dictionary. Two rules came out of that comparison: the
 * same Ctrl+F means two different things depending on where the focus is,
 * and the reading view owns a set of paging keys the library never sees.
 */
import type { Translator } from './i18n'

type ShortcutRow = [key: string, label: string]

export const SHORTCUTS: readonly ShortcutRow[] = [
  ['Ctrl / ⌘ + F', '聚焦搜索框；阅读时在 PDF 里查找'],
  ['Ctrl / ⌘ + Enter', '在按标识符添加里查询'],
  ['Ctrl / ⌘ + A', '全选当前列表'],
  ['Ctrl / ⌘ + Z', '撤销上一步'],
  ['Ctrl / ⌘ + Shift + C', '复制格式化引文'],
  // ASCII hyphen: the handler answers e.key === '-', and the machine-readable
  // key says Control+-. A typographic minus is a printed glyph, not a key.
  ['Ctrl / ⌘ + = / -', '调整界面字号'],
  ['↑ / ↓', '在文献间移动'],
  ['Home / End', '跳到列表首尾'],
  ['Enter', '打开选中的文献'],
  ['Delete', '把选中的文献移入回收站'],
  ['F2', '重命名选中的文件夹'],
  ['F3 / Shift + F3', '阅读时跳到下一个 / 上一个匹配'],
  // The find box itself answers Enter and Shift+Enter; the two arrow buttons
  // named them only in a mouse tooltip, and the sheet said nothing at all.
  ['Enter / Shift + Enter', '阅读时在查找匹配间前后移动'],
  // The row menu is reachable from the keyboard, but until now the sheet
  // never said so; a reader who never right-clicks a row had no way to find
  // the copy-BibTeX / copy-DOI commands.
  ['Shift + F10 / Menu', '打开选中行的操作菜单'],
  ['PageUp / PageDown / Space', '阅读时翻页'],
  // Esc answers the filter boxes first: saying only "close the panel" told
  // the reader the opposite of what those three inputs do.
  ['Esc', '关闭当前面板或回到列表；在筛选框或搜索框内清空输入'],
  ['双击一条文献', '打开阅读视图']
]

/**
 * The same keys in the notation `aria-keyshortcuts` announces.
 *
 * A shortcut written only in a placeholder disappears as soon as the box
 * has text, and a shortcut written only in the settings sheet is something
 * a keyboard reader has to already know to look for. These four are the
 * ones attached to a control that can actually receive focus; the sheet's
 * rows stay the human-readable source, and this object is the machine
 * readable one so the two can be checked against each other in a test.
 * `paneFilter` is the one key a filter input owns while it has focus.
 */
export const SHORTCUT_ACCESSIBLE_KEYS = {
  paneFilter: 'Escape',
  // The library search box answers the same Escape the three pane filters
  // do, but only while it holds a word; an empty box leaves the key to the
  // overlay stack. It also owns Ctrl+F, the sheet's first row.
  searchBox: 'Control+F Escape',
  find: 'Control+F',
  // In the reading view the same key belongs to the PDF find box, whose
  // capture-phase handler takes it away from the library search and puts
  // the caret there; F3 and Shift+F3 then walk the hits. The sheet lists
  // the keys in words, but until now the control that answers them said
  // nothing to an accessibility tree.
  pdfFind: 'Control+F F3 Shift+F3 Enter Shift+Enter',
  // The two arrow buttons and the close button named their keys only in a
  // mouse `title`, which an `aria-label` wins over in the accessible name.
  // A keyboard reader focusing the button heard "previous match" with no
  // way to learn that the sheet's find keys act on it too.
  pdfFindPrev: 'Shift+Enter Shift+F3',
  pdfFindNext: 'Enter F3',
  pdfFindClose: 'Escape',
  // The identifier pane's own textarea owns this one; advertising it on the
  // button was the only machine-readable copy the sheet had, and a button
  // with focus never answers Ctrl/⌘+Enter.
  runIdentifier: 'Control+Enter',
  // A single-line dialog field answers Enter by submitting and Escape by
  // dismissing, both from the same focused box. The sheet describes Escape
  // in words; these two names go on the controls that own the keys.
  dialogField: 'Enter Escape',
  dialogSubmit: 'Enter',
  // A full-text or references hit answers Enter and Space from its focused
  // row, the same `isActivationKey` rule the catalogue's column headers use.
  // The sheet says so in words; this is the machine-readable copy on the row.
  activation: 'Enter Space',
  copyCitation: 'Control+Shift+C',
  // The "more" menu offers the library-level undo and the two font steps as
  // buttons, but their keys were only in a mouse tooltip while the sheet
  // promised them to everybody. The menu items now say the same thing to an
  // accessibility tree that the settings sheet says to the eye.
  undo: 'Control+Z',
  smallerFont: 'Control+-',
  largerFont: 'Control+='
} as const

/** The key column is hardware notation except the last row, which names a
 *  gesture. Only that one goes through the translator. */
export function shortcutRows(t: Translator): [string, string][] {
  return SHORTCUTS.map(([key, label]) => [
    key === '双击一条文献' ? t(key) : key,
    t(label)
  ])
}
