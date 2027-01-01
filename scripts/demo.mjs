/**
 * Write a throwaway library of invented papers and screenshot the app on it.
 *
 * The README needs pictures, and the obvious way to get them — point the app
 * at the real library and press PrtSc — puts somebody's actual reading list,
 * their note text and their file paths into a public repository.  So the
 * screenshots are taken against a library that does not exist: made-up titles,
 * made-up authors, and PDFs generated here out of thin air.
 *
 * 截图之外，运行过程中生成的数据都属于本次验收。
 * 每次用 mkdtemp 独占一个 profile；不复用或清理旧的 .demo。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { root, electronBin } from './_shared.mjs'

const { values } = parseArgs({ options: { executable: { type: 'string' }, out: { type: 'string' } } })
if (values.executable === '' || values.out === '') throw new Error('路径不能为空')
const bin = values.executable ? path.resolve(values.executable) : electronBin()
const outDir = values.out ? path.resolve(values.out) : path.join(root, 'docs', 'screenshots')
const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-demo-'))
// 仅登记刚刚原子创建的目录。播种、启动、断言或截图复制失败也会走同一清理路径。
process.once('exit', () => fs.rmSync(demoDir, { recursive: true, force: true, maxRetries: 5 }))
console.log('[demo] profile', demoDir)
const libDir = path.join(demoDir, 'library')
const pdfDir = path.join(demoDir, 'pdfs')
// 在输出目录同卷暂存，通过 rename 发布，不跟随同名旧截图的链接。
fs.mkdirSync(outDir, { recursive: true })
const shotsDir = fs.mkdtempSync(path.join(outDir, '.demo-shots-'))
process.once('exit', () => fs.rmSync(shotsDir, { recursive: true, force: true, maxRetries: 5 }))

/* ------------------------------------------------------------------ PDF ---- */

const PAGE_W = 595
const PAGE_H = 842
const LEFT = 64
const RIGHT = 64
const TOP = 780

/** Rough advance width for Helvetica, in em.  Good enough to wrap a line
 *  without running off the page; a real metric table would buy nothing here. */
const AVG = 0.5

function esc(s) {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function wrap(text, size) {
  const room = PAGE_W - LEFT - RIGHT
  const per = Math.max(8, Math.floor(room / (size * AVG)))
  const words = String(text).split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  for (const w of words) {
    const next = line ? line + ' ' + w : w
    if (next.length > per && line) {
      lines.push(line)
      line = w
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines
}

/**
 * Lay out blocks into pages.
 *
 * Returns the content streams and, for every line, where it landed.  The
 * geometry is what lets the script place its two seeded highlights on the
 * lines they claim to mark: a rect guessed at by eye lands on the wrong line,
 * and a screenshot of a highlight over blank paper is worse than none.
 * `y` stays measured from the bottom, the way PDF text is positioned; the
 * rects the app wants are 0..1 from the top.
 */
function layout(blocks) {
  const pages = []
  const lines = []
  let ops = []
  let y = TOP
  let page = 0
  const flush = () => {
    if (ops.length) pages.push(ops.join('\n'))
    ops = []
    y = TOP
    page += 1
  }
  for (const b of blocks) {
    const size = b.size ?? 10
    const font = b.font ?? 'F1'
    const indent = b.indent ?? 0
    for (const line of wrap(b.text, size)) {
      const lead = size * 1.35
      if (y - lead < 56) flush()
      y -= lead
      ops.push(`BT /${font} ${size} Tf ${LEFT + indent} ${y.toFixed(2)} Td (${esc(line)}) Tj ET`)
      lines.push({
        page: page + 1,
        text: line,
        x: LEFT + indent,
        base: y,
        size,
        width: Math.min(line.length * size * AVG, PAGE_W - LEFT - indent - RIGHT)
      })
    }
    y -= b.gap ?? size * 0.4
  }
  flush()
  return { pages, lines }
}

/** The rect the app stores: 0..1, y from the top. */
function rectOf(line) {
  return {
    x: +(line.x / PAGE_W).toFixed(4),
    y: +((PAGE_H - (line.base + line.size * 0.75)) / PAGE_H).toFixed(4),
    w: +(line.width / PAGE_W).toFixed(4),
    h: +((line.size * 1.05) / PAGE_H).toFixed(4)
  }
}

function buildPdf(pages) {
  const heads = []
  let body = '%PDF-1.7\n'
  const add = (id, text) => {
    heads.push(body.length)
    body += `${id} 0 obj\n${text}\nendobj\n`
  }
  const pageIds = []
  let next = 6
  for (let i = 0; i < pages.length; i++) {
    pageIds.push([next, next + 1])
    next += 2
  }
  add(1, '<< /Type /Catalog /Pages 2 0 R >>')
  add(2, `<< /Type /Pages /Kids [${pageIds.map((p) => `${p[0]} 0 R`).join(' ')}] /Count ${pages.length} >>`)
  add(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  add(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>')
  pages.forEach((content, i) => {
    const [pid, cid] = pageIds[i]
    add(
      pid,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        '/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> ' +
        `/Contents ${cid} 0 R >>`
    )
    add(cid, `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`)
  })
  const start = body.length
  const n = next
  let xref = `xref\n0 ${n}\n0000000000 65535 f \n`
  for (let i = 1; i < n; i++) {
    // ids are allocated in the same order the objects were written, so the
    // offset of object i is the i-th one recorded
    xref += `${String(heads[i - 1] ?? 0).padStart(10, '0')} 00000 n \n`
  }
  body += xref
  body += `trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

/* ----------------------------------------------------------------- data ---- */

const VENUES = [
  'Journal of Imaginary Results',
  'Transactions on Placeholder Methods',
  'Proceedings of the Workshop on Synthetic Benchmarks',
  'Reviews of Hypothetical Systems',
  'Letters on Contrived Examples'
]

// Invented end to end.  The DOIs use the 10.5555 prefix that is reserved for
// examples, so nothing here resolves to a real paper by accident.
const PAPERS = [
  ['Retrieval That Admits When It Is Guessing', ['A. Larkspur', 'M. Okonkwo', 'B. Fen'], 2023, 'Benchmarks'],
  ['A Small Study of Very Large Tables', ['P. Vermeer', 'S. Haddad'], 2022, 'Benchmarks'],
  ['Notes on Reading the Same Paragraph Twice', ['K. Adeyemi', 'R. Lindqvist', 'T. Nakamura'], 2024, 'Writing'],
  ['How Much Context Is Too Much Context', ['M. Okonkwo', 'D. Ferraro'], 2024, 'Reading queue'],
  ['Spacing Out: Margins and Reading Speed', ['B. Fen', 'A. Larkspur'], 2021, 'Reading queue'],
  ['Citations That Point Nowhere', ['S. Haddad', 'K. Adeyemi'], 2023, 'Writing'],
  ['On the Care and Feeding of a Reference List', ['R. Lindqvist'], 2020, 'Writing'],
  ['Duplicate Detection for People Who Hoard PDFs', ['T. Nakamura', 'P. Vermeer'], 2024, 'Benchmarks'],
  ['An Annotated Bibliography of Nothing in Particular', ['D. Ferraro', 'M. Okonkwo', 'S. Haddad'], 2022, 'Archive'],
  ['The Cost of Re-reading the Abstract', ['A. Larkspur', 'K. Adeyemi'], 2023, 'Reading queue'],
  ['Sorting a Library by Colour', ['B. Fen', 'R. Lindqvist'], 2019, 'Archive'],
  ['Why the Second Edition Is Never Free', ['P. Vermeer'], 2021, 'Archive'],
  ['A Field Guide to Half-Remembered Papers', ['M. Okonkwo', 'T. Nakamura'], 2024, 'Reading queue'],
  ['Indexing Without Reading', ['S. Haddad', 'D. Ferraro', 'B. Fen'], 2022, 'Benchmarks'],
  ['The Reference You Were Thinking Of Does Not Exist', ['K. Adeyemi', 'A. Larkspur'], 2023, 'Writing'],
  ['Folders, Tags, and the Space Between', ['R. Lindqvist', 'P. Vermeer'], 2020, 'Archive'],
  ['Reading Lists as a Form of Procrastination', ['T. Nakamura'], 2024, 'Reading queue'],
  ['Two Papers, One DOI', ['D. Ferraro', 'K. Adeyemi'], 2021, 'Archive']
]

const ABSTRACT =
  'This note describes a small experiment run entirely on synthetic material, ' +
  'which is the only kind of material that can be published without worrying ' +
  'about whether the numbers were ever true. We report, at length, on a method ' +
  'that retrieves paragraphs from documents and then declines to say anything ' +
  'about them. The retrieval stage is standard; the declining stage is the ' +
  'contribution. Readers who were expecting a comparison against a strong ' +
  'baseline will not find one here, because no strong baseline was consulted.'

const BODY =
  'The rest of this document exists so that the reader pane has something to ' +
  'render. It mentions retrieval, indexing, annotation and highlighting several ' +
  'times, which is enough for a full-text search to have something to find. ' +
  'Every sentence is filler and none of it means anything.'

function paperPdf(title, authors, year, venue) {
  const blocks = [
    { text: title, size: 17, font: 'F2', gap: 6 },
    { text: authors.join(', '), size: 10, font: 'F3', gap: 14 },
    { text: `${venue}, ${year}`, size: 9, font: 'F3', gap: 20 },
    { text: 'Abstract', size: 12, font: 'F2', gap: 4 },
    { text: ABSTRACT, size: 10, indent: 18, gap: 14 },
    { text: '1  Introduction', size: 12, font: 'F2', gap: 4 },
    { text: BODY, size: 10, gap: 8 },
    { text: BODY, size: 10, gap: 14 },
    { text: '2  Method', size: 12, font: 'F2', gap: 4 },
    { text: BODY, size: 10, gap: 8 },
    { text: BODY, size: 10, gap: 14 },
    { text: '3  Results', size: 12, font: 'F2', gap: 4 },
    { text: BODY, size: 10, gap: 8 },
    { text: BODY, size: 10, gap: 14 },
    { text: 'References', size: 12, font: 'F2', gap: 4 },
    { text: '[1] A. Larkspur and M. Okonkwo. Retrieval that admits when it is guessing. ' + VENUES[0] + ', 2023.', size: 9, gap: 2 },
    { text: '[2] P. Vermeer. A small study of very large tables. ' + VENUES[1] + ', 2022.', size: 9, gap: 2 },
    { text: '[3] K. Adeyemi et al. Notes on reading the same paragraph twice. ' + VENUES[2] + ', 2024.', size: 9, gap: 0 }
  ]
  const { pages, lines } = layout(blocks)
  const buf = buildPdf(pages)
  const find = (re) => lines.find((l) => re.test(l.text))
  const marks = [
    { re: /^This note describes/, color: 'yellow' },
    { re: /^1 Introduction/, color: 'green' }
  ]
    .map((m) => {
      const line = find(m.re)
      return line ? { ...m, page: line.page, rect: rectOf(line), text: line.text } : null
    })
    .filter(Boolean)
  return { buf, marks }
}

const folders = [
  { id: 'f-read', name: 'Reading queue', parent_id: null },
  { id: 'f-write', name: 'Writing', parent_id: null },
  { id: 'f-bench', name: 'Benchmarks', parent_id: null },
  { id: 'f-archive', name: 'Archive', parent_id: null },
  { id: 'f-child', name: 'Last year', parent_id: 'f-archive' }
]

const byName = new Map(folders.map((f) => [f.name, f.id]))

// before anything is written: the PDFs are produced while the document list
// is built, so the directories have to exist by then
fs.mkdirSync(libDir)
fs.mkdirSync(pdfDir)

const marks = []

const docs = PAPERS.map((p, i) => {
  const [title, authors, year, folder] = p
  const id = 'demo-' + String(i + 1).padStart(3, '0')
  const venue = VENUES[i % VENUES.length]
  const hasPdf = i % 3 !== 1
  const pdf = hasPdf ? path.join(pdfDir, `demo-${String(i + 1).padStart(3, '0')}.pdf`) : undefined
  const made = hasPdf ? paperPdf(title, authors, year, venue) : null
  if (made) {
    fs.writeFileSync(pdf, made.buf)
    if (made.marks.length) marks.push({ id, marks: made.marks })
  }
  return {
    id,
    title,
    authors: authors.map((a) => {
      const [first, last] = a.split(' ')
      return { first_name: first, last_name: last }
    }),
    year,
    source: venue,
    abstract: ABSTRACT,
    // Fields the details pane lists under 全部字段. Without them the demo
    // screenshots would show an empty read-only block instead of the inputs.
    identifiers: {
      doi: `10.5555/demo.${year}.${String(i + 1).padStart(3, '0')}`,
      isbn: `9785555${String(i + 1).padStart(4, '0')}`
    },
    accessed: `2024-${String(1 + (i % 12)).padStart(2, '0')}-01`,
    month: 1 + (i % 12),
    day: 1 + (i % 27),
    city: 'Columbus',
    genre: 'Synthetic Results',
    websites: [`https://example.org/demo-${String(i + 1).padStart(3, '0')}`],
    citation_key: `demo${year}${String.fromCharCode(97 + (i % 26))}`,
    type: i % 4 === 0 ? 'journal' : 'conference_proceedings',
    folder_uuids: [byName.get(folder), i % 5 === 0 ? byName.get('Writing') : null].filter(Boolean),
    file_attached: hasPdf,
    localPdf: pdf,
    pages: '12',
    volume: String(1 + (i % 9)),
    issue: String(1 + (i % 4)),
    publisher: 'Society for Synthetic Results',
    keywords: ['synthetic', i % 2 ? 'retrieval' : 'annotation'],
    tags: i % 3 === 0 ? ['to read'] : i % 3 === 1 ? ['method'] : [],
    starred: i % 4 === 0,
    read: i % 3 !== 2,
    created: `2024-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}T09:00:00.000Z`,
    last_modified: `2024-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}T09:00:00.000Z`
  }
})

// Two highlights, placed on the lines they quote by the same layout pass that
// put those lines on the page.  Only the first paper gets them, because the
// reader screenshot is taken on the first paper.
const annotations = (marks.find((m) => m.id === 'demo-001')?.marks ?? []).map((m, i) => ({
  id: 'demo-ann-' + (i + 1),
  docId: 'demo-001',
  page: m.page,
  type: 'highlight',
  color: m.color,
  rects: [m.rect],
  text: m.text,
  created: '2024-05-0' + (i + 1) + 'T09:00:00.000Z'
}))
console.log('[demo] seeded highlights', annotations.length)

/* ------------------------------------------------------------------ run ---- */

const written = docs.filter((d) => d.localPdf).length
fs.writeFileSync(
  path.join(libDir, 'library.json'),
  JSON.stringify({ docs, folders, syncedAt: '2024-12-01T09:00:00.000Z' })
)
fs.writeFileSync(path.join(libDir, 'annotations.json'), JSON.stringify(annotations))
// Synthetic counts only. Keep zero and missing distinct without any network access.
const citationEntries = Object.fromEntries(docs.flatMap(({ id, identifiers }, i) => {
  if (i % 5 === 2) return []
  const count = i === 0 ? 0 : (i * 37) % 211
  const crossref = { count, source: 'crossref', doi: identifiers.doi, fetchedAt: '2024-12-01T09:00:00.000Z' }
  return [[id, { crossref }]]
}))
fs.writeFileSync(path.join(libDir, 'citationCounts.json'), JSON.stringify({ version: 2, entries: citationEntries }))
fs.writeFileSync(
  path.join(libDir, 'notes.json'),
  JSON.stringify({
    // on the paper the details screenshot is taken on, so the note field has
    // something in it rather than its placeholder
    'demo-002': 'Worth re-reading before the writing retreat.'
  })
)
fs.writeFileSync(
  path.join(libDir, 'config.json'),
  JSON.stringify(
    {
      pdfDir,
      fontSize: 15,
      theme: 'dark',
      pdfContinuous: false,
      citeStyle: 'author-year',
      // 0 is the all-pages budget. Leaving the key out would do the same, but
      // the demo config spells out every setting it cares about.
      ftPages: 0,
      paneLeft: 260,
      paneRight: 46,
      savedSearches: [
        {
          id: 'demo-search',
          name: 'synthetic retrieval',
          query: 'retrieval',
          folderId: null,
          starred: false
        }
      ]
    },
    null,
    2
  )
)
console.log('[demo] library', docs.length, 'docs', folders.length, 'folders', written, 'pdfs')

// 只传运行桌面所需的环境项；不继承凭证、代理、调试注入或索引上限。
const env = {}
for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'DISPLAY',
  'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'MENDELEY_DEMO_SKY']) {
  if (process.env[key] !== undefined) env[key] = process.env[key]
}
env.MENDELEY_DEMO_PROFILE = demoDir
env.MENDELEY_FT_DIR = path.join(demoDir, 'ft')
env.MENDELEY_DEMO_OUT = shotsDir
// 在主进程模块加载前，系统默认下载路径和临时 worker 也只能落在合成目录。
for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'TEMP', 'TMP', 'TMPDIR']) {
  env[key] = demoDir
}

const args = ['--demo', `--user-data-dir=${demoDir}`, '--disable-background-networking', '--disable-component-update', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND']
if (!values.executable) args.unshift(root)
const child = spawn(bin, args, { stdio: 'inherit', env, cwd: demoDir })
// 中断时先停止本次子进程，等 close 再清理其仍可能持有的文件。
let interrupted = false
const stop = () => { interrupted = true; child.kill() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
// A demo that never takes its four screenshots still holds the packaged app,
// the synthetic profile and the CI job open. The update-schedule smoke uses
// the same clock; a timeout counts as an interrupted run, i.e. a failure,
// rather than leaving an unhandled rejection from the kill.
const timer = setTimeout(() => {
  console.error('[demo] timed out after 180s')
  stop()
}, 180000)
timer.unref()
const code = await new Promise((resolve) => {
  // A spawn that fails (an --executable path removed after existsSync, or a
  // permission refusal) used to reject here: `clearTimeout` was skipped, the
  // two signal listeners stayed registered, and Node printed an unnamed
  // unhandled rejection. The update-schedule smoke resolves on its error
  // arm for the same reason; a launch failure is an interrupted run.
  child.once('error', (e) => {
    console.error('[demo] could not launch:', String(e))
    interrupted = true
    resolve(1)
  })
  child.once('close', (code, signal) => resolve(signal || interrupted ? 1 : (code ?? 1)))
})
clearTimeout(timer)
process.off('SIGINT', stop)
process.off('SIGTERM', stop)
if (code !== 0) {
  process.exitCode = code
} else {
  // 子进程提前以 0 退出也不能把上次的截图当作本次通过。
  const names = ['01-library-dark', '02-reader-dark', '03-fulltext-dark', '04-library-light'].map(n => n + '.png')
  for (const name of names) {
    const shot = fs.lstatSync(path.join(shotsDir, name))
    if (!shot.isFile() || !shot.size) throw new Error(`缺少本次截图：${name}`)
  }
  for (const name of names) fs.renameSync(path.join(shotsDir, name), path.join(outDir, name))
  console.log('[demo] 四项验收通过，截图目录：', outDir)
}
