import type { Translator } from './i18n'

/**
 * Why a command in the 更多 menu is off.
 *
 * An entry's `title` describes what pressing it would do. When that same
 * sentence is left on a disabled entry, it answers a question nobody asked:
 * 查重 in an empty library says it finds duplicates by DOI, 清空最近的搜索
 * with no history offers to hide suggestions, and 刷新被引次数 during a run
 * explains the three sources instead of saying the run is still going. The
 * export card already swaps to a whole reason sentence when it is off; this
 * module gives the other card the same rule in one place.
 *
 * The reason also has to reach the accessibility tree. `menuNav` deliberately
 * leaves disabled choices out of the arrow-key stops, so a `title` on one of
 * them can never be focused and a screen reader reading the menu gets a row
 * of grey commands with no explanation. `MenuButton` puts this sentence in a
 * `sr-only` span inside the disabled button, where it becomes part of the
 * button's accessible name, and prefers it as the mouse tooltip too.
 *
 * The sentences are whole dictionary keys, so an English interface never
 * assembles a half-translated line. Pure: the translator is injected.
 */
export type MenuDisabledWhy =
  | 'noDocs'
  | 'noSavedSearch'
  | 'noRecentSearches'
  | 'refreshBusy'
  | 'noUndo'
  | 'undoBusy'
  | 'updateBusy'
  | 'syncBusy'
  | 'noDocsToExport'
  | 'noSelectionToCopy'

export const MENU_DISABLED_HINT: Record<MenuDisabledWhy, string> = {
  noDocs: '库里还没有文献，先导入或同步后再来查重。',
  noSavedSearch: '先选一个文件夹或输入搜索词，才能存成虚拟文件夹。',
  noRecentSearches: '还没有用过的搜索词，输入框里搜一次就会出现在这里。',
  refreshBusy: '上一次补查被引次数还在进行，等它结束或点停止后再来。',
  noUndo: '还没有可以撤销的批量操作。',
  undoBusy: '上一次撤销还在进行，等它结束再来。',
  updateBusy: '更新正在后台进行，等它结束再来。',
  // The same sentence the annotation channel already answers with when a
  // sync is still finishing, so a disabled 「重新全量同步」 and a refused
  // highlight press cannot disagree about what the reader should wait for.
  syncBusy: '上一次同步还在收尾，请稍后再试。',
  noDocsToExport: '库里还没有文献，先导入或同步后再导出。',
  noSelectionToCopy: '先选中一条文献，才能复制它的引文。'
}

export function menuDisabledHint(t: Translator, why: MenuDisabledWhy): string {
  return t(MENU_DISABLED_HINT[why])
}

/** A disabled entry shows the reason; a live one keeps its description. */
export function menuItemTitle(title: string | undefined, disabledHint: string | undefined, disabled: boolean): string | undefined {
  return disabled ? (disabledHint ?? title) : title
}
