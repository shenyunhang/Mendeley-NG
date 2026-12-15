/**
 * The words on one row of the cross-document annotation list.
 *
 * The row's open button carries the same sentence twice, once as its
 * accessible name and once as its tooltip; its quoted text is both the
 * `title` and the visible child of one span; the copy button repeats its
 * label for the same two reasons. On a window with several dozen rows that
 * is half a dozen interpolated translations per row on every App render.
 *
 * One call answers all of them, so a sentence cannot drift from the label
 * that names it either. Pure: the translator and the shape of a highlight
 * are passed in, no React, no DOM, no clock.
 */
import type { Annotation, Doc } from '../../shared/types'
import type { Translator } from './i18n'

export interface NoteRowLabels {
  /** Accessible name and tooltip of the "open this page" button. */
  openHint: string
  /** The quoted highlight, or its interface-language fallback. */
  text: string
  /** Accessible name and tooltip of the copy button. */
  copyHint: string
}

/**
 * `labelFor` is `shownAnnotationLabel`, the component's own rule for what a
 * highlight prints. Keeping it injected means the reader's own writing is
 * still never looked up as a dictionary key.
 */
export function noteRowLabels(
  doc: Doc | undefined,
  page: number,
  a: Annotation,
  tr: Translator,
  labelFor: (a: Annotation, tr: Translator) => string
): NoteRowLabels {
  return {
    openHint: doc
      ? tr('打开 {title} 第 {page} 页', { title: doc.title ?? '', page })
      : tr('这篇已不在库中'),
    text: labelFor(a, tr),
    copyHint: tr('复制这条标注的文本')
  }
}

export interface NoteRowStaticLabels {
  /** The group header when its paper is no longer in the library. */
  missing: string
  /** The delete button's visible word, tooltip and accessible name. */
  deleteHint: string
  copyLabel: string
  deleteLabel: string
}

/**
 * The words a row repeats that do not depend on the row at all.
 *
 * A windowed notes pane can show dozens of groups and rows; asking the
 * dictionary for 「删除这条标注」 twice per row and 「(已不在库中)」 twice per
 * group on every render is string work whose answer is fixed by the language.
 * One memo over the translator serves the whole pane.
 */
export function noteRowStaticLabels(tr: Translator): NoteRowStaticLabels {
  return {
    missing: tr('(已不在库中)'),
    deleteHint: tr('删除这条标注'),
    copyLabel: tr('复制'),
    deleteLabel: tr('删除')
  }
}
