/**
 * What a recycle-bin row says when the reader hovers it.
 *
 * The hint answers the one question a row in the bin raises: is there still
 * a file to open, or will this press show the details instead. It is the
 * reader's own title plus one interface sentence, so it changes with the
 * title and with the interface language, and with nothing else.
 *
 * The list is windowed, but the hint used to be interpolated in the render
 * body for every visible row on every App render. A `Doc` keeps its identity
 * across a rename or a restore, so the sentence belongs with that row in a
 * weak cache, exactly like the row's search hay.
 *
 * Pure: no React, no DOM, no clock.
 */
import type { Doc } from '../../shared/types'
import type { Translator } from './i18n'

/** Byte-for-byte the sentence the old inline `openHint` built. */
export function trashOpenHint(d: Doc, t: Translator): string {
  return t(
    d.localPdf
      ? '{title}　点一下打开 PDF'
      : '{title}　没有本地文件，点一下看详情',
    { title: d.title ?? '' }
  )
}

export interface TrashHintCache {
  /** One sentence per row object and per interface language. */
  hintFor(d: Doc, t: Translator): string
}

export function createTrashHintCache(): TrashHintCache {
  const cache = new WeakMap<Doc, { t: Translator; text: string }>()
  return {
    hintFor(d, t) {
      const hit = cache.get(d)
      if (hit && hit.t === t) return hit.text
      const text = trashOpenHint(d, t)
      cache.set(d, { t, text })
      return text
    }
  }
}
