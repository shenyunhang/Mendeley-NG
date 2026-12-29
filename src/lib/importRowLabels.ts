/**
 * The words on one row of the import preview.
 *
 * A BibTeX file can hold thousands of entries and the preview answers about
 * twenty progress pings during a run. A window of forty rows used to ask the
 * dictionary for 「(无标题)」 twice, 「重复」, 「已导入」 and an interpolated
 * 「导入「{title}」」 on every ping, then concatenate the same author, year
 * and source line again. None of those answers depend on the progress counter
 * or on a checkbox press.
 *
 * The fixed words hang on the translator alone; the one sentence built from
 * the reader's own title belongs to that entry in a weak cache, like the
 * recycle bin's hover hint. Pure: no React, no DOM, no Electron, no clock.
 */
import type { Entry } from './importText'
import type { Translator } from './i18n'
import { boundedSkipSampleName } from '../../shared/skipSample'

export interface ImportRowLabels {
  /** The visible title and the aria-label's fallback share one answer. */
  untitled: string
  duplicate: string
  imported: string
}

export function importRowLabels(t: Translator): ImportRowLabels {
  return {
    untitled: t('(无标题)'),
    duplicate: t('重复'),
    imported: t('已导入')
  }
}

/** Byte-for-byte the sentence the old inline `aria-label` built. An entry
 *  is parsed from a legal 16 MiB BibTeX/RIS file, so one field can be much
 *  longer than any one-line accessible name; the same 500-character prefix
 *  the diagnostic samples use keeps ordinary entries unchanged. [推断] */
export function importEntryLabel(e: Entry, t: Translator, untitled: string): string {
  return t('导入「{title}」', { title: boundedSkipSampleName(e.title || untitled) })
}

export interface ImportEntryLabelCache {
  /** One sentence per entry object and per interface language. */
  labelFor(e: Entry, t: Translator, untitled: string): string
}

export function createImportEntryLabelCache(): ImportEntryLabelCache {
  const cache = new WeakMap<Entry, { t: Translator; untitled: string; text: string }>()
  return {
    labelFor(e, t, untitled) {
      const hit = cache.get(e)
      if (hit && hit.t === t && hit.untitled === untitled) return hit.text
      const text = importEntryLabel(e, t, untitled)
      cache.set(e, { t, untitled, text })
      return text
    }
  }
}

/** The author, year and source line next to an entry's title. The old inline
 *  concatenation answered with three fragments; one string now serves both
 *  the visible line and any tooltip that needs the whole source. */
export function importEntryMetaLine(e: Entry): string {
  return boundedSkipSampleName(e.authors?.[0]?.last_name)
    + (e.year ? ` ${e.year}` : '')
    + (e.source ? ` · ${boundedSkipSampleName(e.source)}` : '')
}
