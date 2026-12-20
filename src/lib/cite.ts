import type { Author, Doc } from '../../shared/types'
import { citationKeyStem } from './citeKey'
import { toBibtex } from './export'

/**
 * Formatted citations for pasting into a manuscript.
 *
 * The point of this module is the one action a reference manager is used for
 * most often: pick a paper, get a citation, paste.  Exporting a whole BibTeX
 * file and hunting for the entry by hand is what the app used to force.
 */

export type CiteStyle = 'author-year' | 'authors' | 'numeric' | 'full' | 'key' | 'bibtex'

interface CiteStyleDef {
  key: CiteStyle
  label: string
  /** What a user is supposed to recognise the style by. */
  sample: string
  /** Whether several documents come out as separate lines or as one list. */
  join: 'lines' | 'list'
}

export const CITE_STYLES: CiteStyleDef[] = [
  { key: 'author-year', label: '作者（年份）', sample: 'Smith et al. (2023)', join: 'lines' },
  { key: 'authors', label: '全部作者', sample: 'Smith J, Jones A', join: 'lines' },
  { key: 'numeric', label: '编号', sample: '[1]', join: 'list' },
  { key: 'full', label: '完整条目', sample: 'Smith J, Jones A. Title. Nature, 2023.', join: 'lines' },
  { key: 'key', label: 'BibTeX key', sample: '\\cite{smith2023}', join: 'lines' },
  { key: 'bibtex', label: 'BibTeX 条目', sample: '@article{smith2023, …}', join: 'lines' }
]

export const DEFAULT_CITE_STYLE: CiteStyle = 'author-year'

export const isCiteStyle = (s: unknown): s is CiteStyle =>
  CITE_STYLES.some((c) => c.key === s)

/** The `<option>` answer the citation-style picker renders. The toolbar is
 *  re-rendered by every search keystroke, while the six labels can only change
 *  with the interface language, so this pure rule belongs to a `useMemo` over
 *  `t` rather than to the JSX body. */
export function citeStyleOptions(
  t: (text: string) => string
): { key: CiteStyle; label: string; sample: string }[] {
  return CITE_STYLES.map((c) => ({ key: c.key, label: t(c.label), sample: c.sample }))
}

/**
 * The picker's whole-value tooltip.
 *
 * The one thing that distinguishes 「作者（年份）」 from 「完整条目」 is the
 * sample, and it used to sit only on the native `<option>`'s `title`.
 * Chromium does not render tooltips for options, a `<select>` popup is not
 * in the document tree the touch tooltip walks, and the option cannot take
 * keyboard focus, so neither a finger nor a screen reader could reach the
 * example. The current style's answer goes on the `<select>` itself: the
 * same visible label, its sample, and the dictionary key for the control's
 * name. `aria-label` stays the short name so the accessible name does not
 * grow a whole citation on every language change.
 */
export function citeStyleHint(t: (text: string) => string, style: CiteStyle): string {
  const def = CITE_STYLES.find((c) => c.key === style)
  if (!def) return t('引文样式')
  return t('引文样式') + ': ' + t(def.label) + ' · ' + def.sample
}

const trim = (s?: string | null) => (s ?? '').trim()

const CJK = /[\u3400-\u9fff]/

const isCjk = (s: string) => CJK.test(s)

/**
 * The name a citation hangs on.  Mendeley splits a name into two fields, and
 * in a Chinese library one of them is routinely empty or a duplicate of the
 * other, so the pair is compared before being joined.
 */
const surname = (a: Author): string => {
  const l = trim(a.last_name)
  const f = trim(a.first_name)
  if (l && f && l !== f) return l
  return l || f
}

/** `Smith J`: the surname and the initials, for a full entry.  Initialising a
 *  Chinese given name would turn 小明 into 小., so those are kept whole. */
const fullName = (a: Author): string => {
  const l = trim(a.last_name)
  const f = trim(a.first_name)
  if (l && f && l !== f) {
    const given = isCjk(f)
      ? f
      : f
          .split(/[\s.\-]+/)
          .filter(Boolean)
          .map((p) => p[0]!.toUpperCase() + '.')
          .join('')
    return `${l} ${given}`
  }
  return l || f
}

/** `Smith` / `Smith and Jones` / `Smith et al.` */
const authorPhrase = (d: Doc): string => {
  const list = (d.authors ?? []).map(surname).filter(Boolean)
  if (!list.length) return 'Anon'
  if (list.length === 1) return list[0]!
  if (list.length === 2) {
    const joint = isCjk(list[0]!) ? '和' : 'and'
    return `${list[0]} ${joint} ${list[1]}`
  }
  return `${list[0]} ${isCjk(list[0]!) ? '等' : 'et al.'}`
}

const allAuthors = (d: Doc): string =>
  (d.authors ?? []).map(fullName).filter(Boolean).join(', ') || 'Anon'

/** A key to fall back on when the document has no citation_key of its own.
 *  The stem is shared with the BibTeX export, so the two really do agree;
 *  only the way the surname is picked belongs to this side. */
const syntheticKey = (d: Doc): string =>
  citationKeyStem(surname((d.authors ?? [])[0] ?? {}), d.year)

const one = (d: Doc, style: CiteStyle): string => {
  switch (style) {
    case 'author-year':
      return `${authorPhrase(d)} (${d.year ?? 'n.d.'})`
    case 'authors':
      return allAuthors(d)
    case 'full': {
      const bits = [allAuthors(d) + '.']
      if (trim(d.title)) bits.push(trim(d.title) + '.')
      if (trim(d.source)) bits.push(trim(d.source) + ',')
      bits.push(`${d.year ?? 'n.d.'}.`)
      return bits.join(' ')
    }
    case 'key':
      return `\\cite{${trim(d.citation_key) || syntheticKey(d)}}`
    default:
      return `${authorPhrase(d)} (${d.year ?? 'n.d.'})`
  }
}

/**
 * `docs` in the order the caller wants them: a [n] citation is numbered by
 * position, so the order is part of the output rather than a detail.
 */
export function formatCitation(docs: Doc[], style: CiteStyle = DEFAULT_CITE_STYLE): string {
  if (!docs.length) return ''
  if (style === 'numeric') return docs.map((_, i) => `[${i + 1}]`).join(', ')
  // One pass over the whole selection, not one `toBibtex([d])` per paper.
  // Calling it once per row gave every entry the disambiguation letter of
  // position 0, so two papers by the same author in the same year came out
  // with the same key and a `\cite{}` in a manuscript pointed at the wrong
  // one. The export's own pass already numbers them by position.
  if (style === 'bibtex') return toBibtex(docs).trim()
  return docs.map((d) => one(d, style)).join('\n')
}
