import { DOC_TYPE_LABELS } from './doctypes'
import type { Translator } from './i18n'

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
 *  use, so a candidate row and an edited record name the same thing. */
export function candidateTypeLabel(type: string | null | undefined, t: Translator): string {
  if (!type) return ''
  return t(DOC_TYPE_LABELS[type] ?? type)
}

export function candidateScoreLabel(score: number, t: Translator): string {
  return t('匹配度 {n}', { n: score.toFixed(2) })
}
