import { docTypeLabel } from './extraTypeLabels'
import type { Translator } from './i18n'
import type { MetaCandidate } from '../../shared/types'
import { boundedSkipSampleName } from '../../shared/skipSample'

/**
 * The catalogue's internal vocabulary is not a label.
 *
 * `MetaCandidate.from` carries identifiers such as `crossref-doi` and
 * `catalog`, and `score` is a bare ratio. Both were rendered as badges, so a
 * reader deciding which candidate to write back saw an internal enum and an
 * unexplained `0.87` next to a paper title. The same values still drive the
 * lookup logic; only the words shown to a person go through here.
 *
 * A value that is not in the small known set is still given a plain name
 * rather than printed verbatim, so a new catalogue source cannot put a new
 * piece of developer vocabulary on screen.
 */
export function candidateSourceLabel(from: string, t: Translator): string {
  switch (from) {
    case 'catalog':
      return t('Mendeley 目录')
    case 'crossref-doi':
      return t('Crossref DOI')
    case 'crossref':
      return t('Crossref 标题')
    case 'arxiv':
      return t('arXiv')
    default:
      return t('其他来源')
  }
}

/** `DOC_TYPE_LABELS` is the same map the type dropdown and the details form
 *  use, so a candidate row and an edited record name the same thing. Types
 *  outside that dropdown still get a plain name; see `extraTypeLabels`. */
export function candidateTypeLabel(type: string | null | undefined, t: Translator): string {
  return docTypeLabel(type, t)
}

export function candidateScoreLabel(score: number, t: Translator): string {
  return t('匹配度 {n}', { n: score.toFixed(2) })
}

/**
 * The title and the author-year-source line that become DOM attributes on a
 * candidate row.
 *
 * `MetaCandidate.title` and every `patch` string crossed IPC under
 * `MAX_CLOUD_BODY_STRING` (256 KiB), which is the right domain for a PATCH
 * body but not for a `title` attribute that is rebuilt on every progress
 * tick and repeated in the row's accessible name. `boundedSkipSampleName`
 * is the same one-line ceiling the diagnostic samples and view tooltips
 * read; ordinary catalogue answers are far below it, so both strings are
 * byte-for-byte unchanged for real rows. [推断]
 */
export function candidateTitleText(c: Pick<MetaCandidate, 'title'>): string {
  return boundedSkipSampleName(c.title)
}

/** The author, year and source line next to a candidate title.
 *
 * It is one string because the row now gives it the same `title` as its
 * visible text: a long journal name gets ellipsis in the narrow pane, and a
 * reader who needs the whole source can hover instead of widening columns.
 * Keeping the rule here also keeps the label and the tooltip from drifting.
 */
export function candidateMetaLine(c: Pick<MetaCandidate, 'patch'>): string {
  return boundedSkipSampleName(c.patch.authors?.[0]?.last_name)
    + (c.patch.year ? ` ${c.patch.year}` : '')
    + (c.patch.source ? ` · ${boundedSkipSampleName(c.patch.source)}` : '')
}
