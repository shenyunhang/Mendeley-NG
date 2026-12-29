import type { Annotation, Doc } from '../../shared/types'
import { bibtexType, hasJournalField, risType } from './exportTypes'
import { citationKeyStem } from './citeKey'
import { makeTranslator, type Translator } from './i18n'
import { annotationPages } from './annotationPages'

/** EndNote ref-type name and its numeric code, which the desktop importer
 *  still relies on.  The names are the ones import.ts maps back from, so a
 *  file exported here round-trips through the importer unchanged. */
const EN_TYPE: Record<string, [string, number]> = {
  journal: ['Journal Article', 17],
  conference_proceedings: ['Conference Proceedings', 47],
  book: ['Book', 6],
  book_section: ['Book Section', 5],
  thesis: ['Thesis', 32],
  report: ['Report', 30],
  working_paper: ['Working Paper', 34],
  web_page: ['Web Page', 12],
  patent: ['Patent', 25],
  magazine_article: ['Magazine Article', 28],
  newspaper_article: ['Newspaper Article', 21],
  computer_program: ['Computer Program', 3],
  generic: ['Generic', 0]
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** BibTeX values are wrapped in braces, so an unmatched brace in a title used
 *  to end the whole record early and silently drop the author, year and DOI.
 *  Escape the three characters that change the parse; import.ts's parser
 *  skips escaped braces when it counts depth, and untex() puts the character
 *  back. A newline inside a field becomes a space. */
const escBib = (s: string) =>
  String(s ?? '')
    .replace(/\r?\n\s*/g, ' ')
    .replace(/([\\{}])/g, '\\$1')

/** RIS is line oriented: every line must start with a two-letter tag. A
 *  newline in a value produced an untagged line that the importer skipped. */
const escRis = (s: string) => String(s ?? '').replace(/\r?\n\s*/g, ' ')

/** The export's date, injected so a caller can assert a fixed day. */
export const todayIso = (now: Date = new Date()) => now.toISOString().slice(0, 10)

const el = (name: string, v?: string | number | null): string =>
  v === undefined || v === null || String(v) === ''
    ? ''
    : `<${name}>${esc(String(v))}</${name}>`

/** BibTeX and EndNote both need a key when the paper has no citation_key.
 *  The stem is shared with the `\cite{...}` a reader copies; only the
 *  disambiguation letter belongs to a whole-file export. */
function surnameKey(d: Doc, i: number): string {
  // The letter is what keeps two papers with the same stem apart. Wrapping
  // at 26 with `% 26` alone gave entry 27 the same key as entry 1, so a
  // whole-library BibTeX export silently repeated `smith2023a`. The cycle
  // index only appears after the first 26, leaving every existing key alone.
  const cycle = Math.floor(i / 26)
  return (
    citationKeyStem(d.authors?.[0]?.last_name ?? '', d.year) +
    String.fromCharCode(97 + (i % 26)) +
    (cycle > 0 ? String(cycle + 1) : '')
  )
}

function authorsFlat(d: Doc): string {
  return (d.authors ?? [])
    .map((a) => [a.first_name, a.last_name].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' and ')
}

/** BibTeX.  A citation_key the user already set is honoured; otherwise we
 *  synthesise one rather than emitting an entry with no key. */
export function toBibtex(docs: Doc[]): string {
  return docs
    .map((d, i) => {
      const key = escBib((d.citation_key || '').trim() || surnameKey(d, i))
      const lines = [
        `  title     = {${escBib(d.title ?? '')}}`,
        `  author    = {${escBib(authorsFlat(d))}}`,
        `  year      = {${escBib(String(d.year ?? ''))}}`
      ]
      if (d.source) {
        const f = hasJournalField(d) ? 'journal' : 'booktitle'
        lines.push(`  ${f}      = {${escBib(d.source)}}`)
      }
      if (d.doi) lines.push(`  doi       = {${escBib(d.doi)}}`)
      if (d.arxiv) lines.push(`  eprint    = {${escBib(d.arxiv)}}`)
      if (d.pages) lines.push(`  pages     = {${escBib(d.pages)}}`)
      if (d.volume) lines.push(`  volume    = {${escBib(d.volume)}}`)
      if (d.publisher) lines.push(`  publisher = {${escBib(d.publisher)}}`)
      if (d.url) lines.push(`  url       = {${escBib(d.url)}}`)
      return `@${bibtexType(d)}{${key},\n${lines.join(',\n')}\n}`
    })
    .join('\n\n')
}

const authorsLine = (d: Doc): string =>
  (d.authors ?? [])
    .map((a) => [a.first_name, a.last_name].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('; ')

/**
 * The notes, as Markdown.
 *
 * This is the only data in the app that exists nowhere else.  Mendeley has no
 * /notes endpoint, so a note written here lives in one JSON file on one
 * machine, and the three bibliography exporters never see it: they take
 * `Doc[]` and a `Doc` has no note on it.  Losing the cache costs a resync and
 * losing a PDF costs a download; losing this costs the reading, which is the
 * one thing that cannot be fetched again.
 *
 * Markdown rather than a fourth bibliography format because nothing imports
 * notes — they get read, pasted into a manuscript, or grepped.  Text that
 * survives being opened in anything is the whole point.
 */
export function toNotesMarkdown(
  docs: Doc[],
  notes: Record<string, string>,
  t: Translator = makeTranslator('zh')
): string {
  const kept = docs.filter((d) => (notes[d.id] ?? '').trim())
  const head = [t('# 笔记导出'), '', t('{n} 条 · {when}', { n: kept.length, when: todayIso() })]
  const body = kept.map((d) => {
    const lines = [`## ${d.title ?? t('(无标题)')}`, '']
    // enough to find the paper again in another program, and no more: this
    // file is for reading the notes, not for replacing the bibliography
    const meta: [string, string | undefined | null][] = [
      [t('作者'), authorsLine(d)],
      [t('年份'), d.year != null ? String(d.year) : ''],
      [t('发表处'), d.source],
      ['citation key', d.citation_key],
      ['DOI', d.identifiers?.doi ?? d.doi]
    ]
    for (const [k, v] of meta) if (v) lines.push(`- ${k}${t('：')}${v}`)
    lines.push('', (notes[d.id] ?? '').trim())
    return lines.join('\n')
  })
  return head.join('\n') + '\n\n' + body.join('\n\n---\n\n')
}

/**
 * The annotations, as Markdown.
 *
 * A highlight is the second kind of data here with no other copy.  Mendeley
 * keeps the rectangles, so the marks themselves survive a resync, but it does
 * not keep the words underneath them — and the words are what the reader
 * marked them for.  The three bibliography exporters take `Doc[]` and never
 * see an annotation, so until now they could not leave the app either.
 *
 * Markdown, for the same reason as the notes: nobody imports highlights.  They
 * get read, pasted into a manuscript, or grepped.  Page order rather than the
 * order they were made in, because this file gets read rather than audited.
 *
 * `library`, when given, is the whole library rather than the selection.  It
 * is what tells "a paper outside the current filter" — which is simply not
 * exported — from "a paper that is no longer in the library at all", whose
 * annotations have no other way out and which therefore come last, together.
 */
export function toAnnotationsMarkdown(
  docs: Doc[],
  anns: Annotation[],
  library?: Doc[],
  t: Translator = makeTranslator('zh')
): string {
  const known = new Set((library ?? docs).map((d) => d.id))
  const byDoc = new Map<string, Annotation[]>()
  const lost: Annotation[] = []
  for (const a of anns) {
    if (!known.has(a.docId)) {
      lost.push(a)
      continue
    }
    const g = byDoc.get(a.docId)
    if (g) g.push(a)
    else byDoc.set(a.docId, [a])
  }

  /** Reading order: page, then down the page, remembering PDF y counts up. */
  const inOrder = (list: Annotation[]) =>
    [...list].sort((x, y) => {
      const px = annotationPages(x)[0] ?? 1
      const py = annotationPages(y)[0] ?? 1
      if (px !== py) return px - py
      const yx = x.pos?.[0]?.y ?? 0
      const yy = y.pos?.[0]?.y ?? 0
      if (yx !== yy) return yy - yx
      // `created` is an ISO timestamp, so lexical order is chronological
      // order. Building a Collator for every tied pair on a whole-library
      // annotation export bought nothing over two string comparisons.
      const cx = String(x.created ?? '')
      const cy = String(y.created ?? '')
      return cx < cy ? -1 : cx > cy ? 1 : 0
    })

  const section = (title: string, d: Doc | undefined, list: Annotation[]): string => {
    const lines = [`## ${title}`, '']
    if (d) {
      const meta: [string, string | undefined | null][] = [
        [t('作者'), authorsLine(d)],
        [t('年份'), d.year != null ? String(d.year) : ''],
        [t('发表处'), d.source],
        ['citation key', d.citation_key],
        ['DOI', d.identifiers?.doi ?? d.doi]
      ]
      for (const [k, v] of meta) if (v) lines.push(`- ${k}${t('：')}${v}`)
      lines.push('')
    }
    for (const a of inOrder(list)) {
      // Three consumers used to derive this page by hand with three
      // different fallbacks. The exported `pNaN` line is not just a label:
      // it is part of the reader's own take-away file.
      const on = annotationPages(a)[0] ?? 1
      const said = (a.text ?? '').replace(/\s+/g, ' ').trim()
      // Mendeley sends a note back as the only text it has, so for anything
      // that came from the cloud the two are the same sentence; printing it
      // twice would make every cloud highlight read twice
      const mine = (a.note ?? '').trim()
      const own = mine && mine !== said ? mine : ''
      const tags = [a.type === 'note' ? t('笔记') : '', own].filter(Boolean)
      lines.push('> ' + (said || own || t('（没有记录到文字）')))
      lines.push('>')
      lines.push(`> — p${on}${tags.length ? ' · ' + tags.join(' · ') : ''}`)
      lines.push('')
    }
    return lines.join('\n')
  }

  const parts = docs
    .filter((d) => byDoc.has(d.id))
    .map((d) => section(d.title ?? t('(无标题)'), d, byDoc.get(d.id) ?? []))
  if (lost.length) parts.push(section(t('（已不在库中）'), undefined, lost))

  const head = [
    t('# 标注导出'),
    '',
    t('{n} 条 · {m} 篇 · {when}', { n: anns.length, m: parts.length, when: todayIso() })
  ]
  return head.join('\n') + '\n\n' + parts.join('\n---\n\n')
}

/**
 * The note left on the doorstep of a folder holding the whole library.
 *
 * "Export" in most programs means "here is a file, good luck".  A reader who
 * is leaving wants the opposite: to be told what they are holding, what it
 * opens in, and what of it cannot be imported anywhere.  Saying the last part
 * out loud is the point — notes and highlights have no import format, and a
 * folder that pretends otherwise would have the reader discovering it after
 * the old library was gone.
 */
export function toExitReadme(
  c: { docs: number; notes: number; anns: number; pdfs: number },
  t: Translator = makeTranslator('zh')
): string {
  const when = todayIso()
  const held = [
    t('{n} 篇文献', { n: c.docs }),
    c.notes ? t('{n} 条笔记', { n: c.notes }) : '',
    c.anns ? t('{n} 条标注', { n: c.anns }) : '',
    c.pdfs ? t('{n} 份 PDF', { n: c.pdfs }) : ''
  ].filter(Boolean)
  const lines = [
    t('Mendeley NG 导出 · {when}', { when }),
    '',
    t('这个文件夹里是：{held}。', { held: held.join(t('、')) }),
    '',
    '  library.bib           ' + t('BibTeX，Zotero / JabRef / LaTeX 都能读'),
    '  library.ris           ' + t('RIS，EndNote / Papers 一类'),
    '  library.endnote.xml   EndNote XML',
    c.notes ? '  notes.md              ' + t('写在每一篇上的笔记') : '',
    c.anns
      ? '  annotations.md        ' + t('高亮与批注，按篇分组，带页码和被划的那句话')
      : '',
    c.pdfs ? '  pdf/                  ' + t('PDF 原件，文件名是它在本地原来的名字') : '',
    '',
    t('怎么拿回去：在要去的地方 import library.bib（或 .ris / .xml），书目就回来了。'),
    c.pdfs
      ? '  ' + t('PDF 是原文件本身，不需要导入；要重新挂回条目，按文件名在 pdf/ 里找。')
      : '  ' + t('这次没有复制 PDF——它们是你在设置里选的那个目录里的原文件，本来就在你手上。')
  ]
  if (c.notes || c.anns) {
    lines.push(
      '',
      t('两件没有导入格式的事，先说清楚：'),
      '  ' + t('笔记和标注没有通用格式，哪个工具都不 import 它们。它们是给你读、粘进稿子、'),
      '  ' + t('或者 grep 的——按篇写好了，翻到哪篇都能对上。')
    )
  }
  lines.push('', t('这次导出没有改动库里的任何东西，也没有联网。'))
  return lines.filter((l) => l !== '').join('\n') + '\n'
}

/** A number of bytes as a reader would say it.  Shared with the confirm box,
 *  which has to state what copying the PDFs will cost before doing it. */
export function humanBytes(n: number): string {
  if (!Number.isFinite(n)) return '0 KB'
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`
  return `${Math.max(1, Math.round(n / 1e3))} KB`
}

export function toRis(docs: Doc[]): string {
  return docs
    .map((d) => {
      const out: string[] = ['TY  - ' + risType(d)]
      if (d.title) out.push('TI  - ' + escRis(d.title))
      if (d.abstract) out.push('AB  - ' + escRis(d.abstract))
      for (const a of d.authors ?? []) {
        const n = [a.last_name, a.first_name].filter(Boolean).join(', ')
        if (n) out.push('AU  - ' + escRis(n))
      }
      if (d.year) out.push('PY  - ' + escRis(String(d.year)))
      if (d.source) {
        out.push((hasJournalField(d) ? 'JO  - ' : 'T2  - ') + escRis(d.source))
      }
      if (d.doi) out.push('DO  - ' + escRis(d.doi))
      if (d.pages) out.push('SP  - ' + escRis(d.pages))
      if (d.volume) out.push('VL  - ' + escRis(d.volume))
      if (d.issue) out.push('IS  - ' + escRis(d.issue))
      if (d.publisher) out.push('PB  - ' + escRis(d.publisher))
      if (d.url) out.push('UR  - ' + escRis(d.url))
      if (d.citation_key) out.push('ID  - ' + escRis(d.citation_key))
      out.push('ER  - ')
      return out.join('\n')
    })
    .join('\n\n')
}

/**
 * EndNote XML.  EndNote's own exporter is the reference here, including the
 * habit of putting one identifier in `electronic-resource-num`, which is the
 * DOI when there is one and the ISBN otherwise — the importer tells them
 * apart by the `10.` prefix.
 */
export function toEndnoteXml(docs: Doc[]): string {
  const records = docs
    .map((d, i) => {
      const [name, code] = EN_TYPE[d.type ?? ''] ?? EN_TYPE.generic
      // only a DOI or an ISBN: the importer reads this one field and tells
      // them apart by the "10." prefix, so an arXiv id here would be imported
      // back as a bogus ISBN
      const ern = d.identifiers?.doi ?? d.doi ?? d.identifiers?.isbn
      const lines = [
        `<ref-type name="${name}">${code}</ref-type>`,
        '<contributors>',
        '<authors>',
        ...(d.authors ?? []).map((a) =>
          el('author', [a.last_name, a.first_name].filter(Boolean).join(', '))
        ),
        '</authors>',
        '</contributors>',
        '<titles>',
        el('title', d.title),
        el('secondary-title', d.source),
        '</titles>',
        el('pages', d.pages),
        el('volume', d.volume),
        el('number', d.issue),
        // BibTeX and RIS escape this value, and every other EndNote field
        // goes through `el` (or `esc` for the nested URL). A hand-edited row
        // with markup in `year` used to break the XML for the whole export.
        d.year ? `<dates>${el('year', d.year)}</dates>` : '',
        el('publisher', d.publisher),
        el('abstract', d.abstract),
        el('electronic-resource-num', ern),
        d.url ? `<urls><related-urls><url>${esc(d.url)}</url></related-urls></urls>` : '',
        d.keywords?.length
          ? `<keywords>${d.keywords.map((k) => el('keyword', k)).join('')}</keywords>`
          : '',
        // EndNote matches records on this, so an entry without a citation key
        // still needs one or the import silently drops it
        el('ref-id', (d.citation_key || '').trim() || surnameKey(d, i))
      ].filter(Boolean)
      return `  <record>\n${lines.map((l) => '    ' + l).join('\n')}\n  </record>`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<xml>\n<records>\n${records}\n</records>\n</xml>\n`
}
