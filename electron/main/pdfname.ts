import { DEFAULT_PDF_TEMPLATE } from '../../shared/types'
import type { Doc } from '../../shared/types'
import {
  isWithinLength, MAX_CLOUD_BODY_STRING, MAX_PDF_NAME_TEMPLATE
} from '../../shared/ipcInputCaps'

/** Name a downloaded PDF from a template.  Segments left empty by a missing
 *  field are dropped rather than leaving a run of dangling separators, so
 *  `{authors} - {year} - {title}` on a paper with no year does not produce
 *  "Knuth -  - On writing". */
export function pdfNameFor(
  doc: Doc | undefined,
  fallback?: string,
  template: string = DEFAULT_PDF_TEMPLATE
): string {
  /** Deliberately the strictest common subset, on every platform: the
   *  downloaded name is what `作者 - 年份 - 标题.pdf` matching reads back, so
   *  letting `:` or a reserved name through on POSIX would give the same
   *  cloud document different filenames on different machines. */
  /** `safe` runs three whole-string regexes, once per template segment, once
   *  per imported or downloaded PDF; the result is sliced to 150 characters
   *  at the end. Fields come from the tolerant library read, so a hand-edited
   *  multi-megabyte title used to hold the main thread for six full passes
   *  before producing the same short name. Bound the input at the same free-
   *  text ceiling `isCloudPatchAllowed` uses on the way out. [推断] */
  const safe = (s: string) =>
    (s || '').slice(0, MAX_CLOUD_BODY_STRING)
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

  /** Windows device names are not legal file basenames, with or without an
   *  extension. Control characters make fs.writeFileSync fail on the same
   *  platform, after the cloud document has already been created. */
  const reserved = (s: string) => /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(s)
  const author = (() => {
    const a = doc?.authors?.[0]
    if (!a) return ''
    const first = a.last_name || a.first_name || ''
    if (!first) return ''
    return doc!.authors!.length > 1 ? `${first} et al.` : first
  })()
  const vals: Record<string, string> = {
    title: safe(doc?.title ?? ''),
    year: doc?.year ? String(doc.year) : '',
    authors: author,
    journal: safe(doc?.source ?? ''),
    key: safe(doc?.citation_key ?? ''),
    type: safe(doc?.type ?? ''),
    doi: safe(doc?.identifiers?.doi ?? doc?.doi ?? '')
  }
  // Split the template, not the expanded value: splitting afterwards also
  // cut a title like "State-of-the-art survey" into five segments and
  // rejoined it with spaces, silently rewriting the title. Empty segments
  // from missing fields are dropped before the pieces are put back.
  // `config:set`, the rename handler and uniquePdfPath all bound the naming
  // template, but the two producers read it from the tolerant config read.
  // Bound at the split itself: the regex replacement below runs once per
  // segment, once per imported or downloaded PDF, and the result is sliced
  // to 150 characters anyway, so a long template is pure main-thread work.
  const boundedTemplate = isWithinLength(template, MAX_PDF_NAME_TEMPLATE)
    ? template
    : DEFAULT_PDF_TEMPLATE
  const parts = boundedTemplate
    .split(/\s*-\s*/)
    // `vals` is a plain object, so a template like `{__proto__}` or
    // `{constructor}` used to read an inherited value and stringify it into
    // the filename ("[object Object].pdf") instead of being dropped like any
    // other unknown placeholder. The keys come from a user-editable template.
    .map((seg) => safe(seg.replace(/\{(\w+)\}/g, (_, k: string) =>
      Object.hasOwn(vals, k) ? vals[k] : ''
    )))
    .filter(Boolean)
  const fallbackBase = safe((fallback || '').replace(/\.pdf$/i, ''))
  let base = safe(parts.join(' - ') || fallbackBase || 'download')
  if (reserved(base)) base = '_' + base
  return (base.slice(0, 150) || 'download') + '.pdf'
}
