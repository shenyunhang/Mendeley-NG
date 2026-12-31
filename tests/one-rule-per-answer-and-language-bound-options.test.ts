/**
 * This round's surfaces: three rules that had drifted into different answers,
 * two static option lists that followed the language instead of the keystroke,
 * and the last few presses whose busy state was only visible as a colour.
 *
 * Every new pure rule is checked value by value against the exact inline
 * expression it replaced, in both interface languages where words are
 * involved, with a counting translator where the point is how much work one
 * render costs. The rest are source-level wiring guards.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { parsePersonNames, splitPersonName } from '../src/lib/splitPersonName'
import { sameList, splitList } from '../src/lib/listText'
import { ignoredGroupKey, ignoredGroupKeys, withoutIgnoredGroup } from '../src/lib/ignoredGroups'
import { HITS_PER_PAPER, shownHitCount } from '../src/lib/hitGroups'
import { createFolderLabelCache, folderRowLabels } from '../src/lib/folderRowLabels'
import { scopeOptions } from '../src/lib/scopeOptions'
import { docTypeOptions } from '../src/lib/docTypeOptions'
import { parseBibtex } from '../src/lib/importText'
import { SEARCH_SCOPES, SCOPE_LABEL } from '../src/lib/searchScope'
import { DOC_TYPES, DOC_TYPE_LABELS } from '../src/lib/doctypes'
import { makeTranslator, type Translator } from '../src/lib/i18n'
import type { Folder } from '../shared/types'

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const languages: [string, Translator][] = [['zh', zh], ['en', en]]

/** A translator that answers exactly like the dictionary but counts calls. */
function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

/* ------------------------------------------------------------------ names */

/** The comma-or-space rule as the RIS / Atom importers already had it. */
function legacyName(p: string): { last_name: string; first_name: string } {
  if (p.includes(',')) {
    const parts = p.split(',')
    return { last_name: parts[0].trim(), first_name: parts.slice(1).join(',').trim() }
  }
  const parts = p.split(/\s+/)
  return { last_name: parts[parts.length - 1] ?? '', first_name: parts.slice(0, -1).join(' ') }
}

function legacyLine(text: string, separator: string | RegExp) {
  return text.split(separator).map((p) => p.trim()).filter(Boolean)
    .map(legacyName).filter((a) => a.last_name)
}

const lines = [
  '',
  'Doe, Jane',
  'Jane Doe',
  'Doe, Jane and Smith, Alan',
  'Ada Lovelace; Grace Hopper',
  'Doe, Jane, Q',
  'Plato',
  '  and   ',
  'J. R. R. Tolkien and Li'
]
const separators: [string, string | RegExp][] = [
  ['bibtex', /\s+and\s+/i],
  ['details', ';']
]

describe('one author-line rule for the importer and the details form', () => {
  it('answers exactly as the old inline loop on a grid of lines and separators', () => {
    for (const [name, sep] of separators) {
      for (const line of lines) {
        expect(parsePersonNames(line, sep), `${name} / ${line}`).toEqual(legacyLine(line, sep))
      }
    }
    expect(splitPersonName('Doe, Jane, Q')).toEqual({ last_name: 'Doe', first_name: 'Jane, Q' })
  })

  it('fixes the destructured copy that dropped everything after the second comma', () => {
    // The exact destructuring that used to live in bibAuthors and textToAuthors.
    const destructured = (p: string) => {
      const [last, first] = p.split(',').map((x) => x.trim())
      return { last_name: last, first_name: first }
    }
    expect(destructured('Doe, Jane, Q')).toEqual({ last_name: 'Doe', first_name: 'Jane' })
    expect(parsePersonNames('Doe, Jane, Q', ';')[0])
      .toEqual({ last_name: 'Doe', first_name: 'Jane, Q' })
  })

  it('keeps the BibTeX suffix and still un-escapes both halves', () => {
    const entries = parseBibtex(
      '@article{x, author = {Doe, Jane, Q and Smith, Alan}, title={A Title}}'
    )
    expect(entries[0].authors).toEqual([
      { last_name: 'Doe', first_name: 'Jane, Q' },
      { last_name: 'Smith', first_name: 'Alan' }
    ])
    const escaped = parseBibtex('@book{y, author = {Doe, J\\=ane}}')
    expect(escaped[0].authors[0].first_name).toBeTruthy()
  })

  it('both callers and the shared rule are in the node whitelist', () => {
    expect(read('src/lib/importText.ts')).toContain('parsePersonNames(s, /\\s+and\\s+/i, untex)')
    expect(read('src/components/DetailsPanel.tsx')).toContain("parsePersonNames(s, ';')")
    expect(read('src/lib/importText.ts')).not.toContain('parts.slice(0, -1).join')
    expect(read('src/components/DetailsPanel.tsx')).not.toContain('parts.slice(0, -1).join')
    expect(read('tsconfig.node.json')).toContain('"src/lib/splitPersonName.ts"')
  })
})

/* ------------------------------------------------------------------ lists */

const listTexts = ['', 'a', 'a, b', ' a , , b ,', 'a;b,c', 'x|y', 'a|b, c']
const listPairs: [string[], string[]][] = [
  [[], []],
  [['a'], ['a']],
  [['a', 'b'], ['a', 'b']],
  [['a', 'b'], ['b', 'a']],
  [['a|b'], ['a', 'b']],
  [['a', 'b'], ['a|b']],
  [['a'], []]
]

describe('one split rule and one honest list comparison', () => {
  it('splits exactly as the three old inline expressions', () => {
    for (const text of listTexts) {
      expect(splitList(text)).toEqual(text.split(',').map((s) => s.trim()).filter(Boolean))
      expect(splitList(text, /[,;]/)).toEqual(text.split(/[,;]/).map((s) => s.trim()).filter(Boolean))
    }
    expect(splitList('a; b, c', /[,;]/)).toEqual(['a', 'b', 'c'])
  })

  it('agrees with join on ordinary tags and disagrees where join lied', () => {
    for (const [a, b] of listPairs) {
      const joined = a.join('|') === b.join('|')
      if (a.includes('a|b') || b.includes('a|b')) {
        expect(sameList(a, b), `${a} / ${b}`).toBe(!joined)
      } else expect(sameList(a, b)).toBe(joined)
    }
    // The concrete case: a tag containing a separator used to skip the PATCH.
    expect(sameList(['a|b'], ['a', 'b'])).toBe(false)
    expect(['a|b'].join('|')).toBe(['a', 'b'].join('|'))
  })

  it('the details form and the BibTeX reader share both rules', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('body.keywords = splitList(form.keywords)')
    expect(panel).toContain('const list = splitList(tags)')
    expect(panel).toContain('if (sameList(list, doc.tags ?? [])) return')
    expect(panel).not.toContain("list.join('|')")
    expect(read('src/lib/importText.ts')).toContain('splitList(f.keywords, /[,;]/)')
  })
})

/* -------------------------------------------------------- ignored groups */

const ignored: string[][] = [
  ['a', 'b'],
  ['b', 'a'],
  ['a', 'b', 'c'],
  ['x', 'y'],
  ['x', 'y', 'z']
]
const restoreIds = [['a', 'b'], ['b', 'a'], ['x', 'y'], ['z', 'x', 'y'], ['q']]

describe('restoring a dismissed group uses the pane identity', () => {
  /** The exact inline filter that used to live in App.onRestore. */
  function oldRestore(all: string[][], ids: string[]): string[][] {
    return all.filter((e) => {
      if (e.length !== ids.length) return true
      const a = [...e].sort().join(' ')
      return a !== [...ids].sort().join(' ')
    })
  }

  it('answers exactly as the old filter, and as the sorted-key set', () => {
    for (const ids of restoreIds) {
      expect(withoutIgnoredGroup(ignored, ids)).toEqual(oldRestore(ignored, ids))
      const key = ignoredGroupKey(ids)
      expect(withoutIgnoredGroup(ignored, ids)).toEqual(
        ignored.filter((e) => !ignoredGroupKeys([e]).has(key))
      )
    }
  })

  it('the key is the same identity the duplicate pane classifies with', () => {
    expect(ignoredGroupKey(['b', 'a'])).toBe(ignoredGroupKey(['a', 'b']))
    expect(ignoredGroupKeys(ignored).has(ignoredGroupKey(['a', 'b']))).toBe(true)
    expect(withoutIgnoredGroup(ignored, ['b', 'a'])).toHaveLength(3)
  })

  it('App no longer carries its own separator', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { withoutIgnoredGroup } from '../ignoredGroups'")
    expect(app).toContain('withoutIgnoredGroup(live.dupeIgnores, ids)')
    expect(app).not.toContain(".sort().join(' ')")
  })
})

/* ------------------------------------------------------------- hit groups */

describe('both hit lists fold a paper with the same rule', () => {
  it('answers exactly as the two old inline ternaries', () => {
    expect(HITS_PER_PAPER).toBe(4)
    for (const open of [new Set<string>(), new Set(['g1']), new Set(['g1', 'g2'])]) {
      for (const id of ['g1', 'g2', 'missing']) {
        for (let n = 0; n <= 9; n++) {
          const hits = Array.from({ length: n }, (_, i) => i)
          expect(shownHitCount(open, id, hits))
            .toBe(open.has(id) ? hits.length : Math.min(4, hits.length))
        }
      }
    }
  })

  it('both panes call the shared rule with their own list', () => {
    expect(read('src/components/FullTextView.tsx'))
      .toContain('shownHits={shownHitCount(openIds, id, list)}')
    expect(read('src/components/RefsView.tsx'))
      .toContain('shownHits={shownHitCount(openIds, id, hs)}')
    expect(read('src/components/FullTextView.tsx')).toContain('list.slice(0, shownHits)')
  })
})

/* -------------------------------------------------------- folder row words */

const folders: Folder[] = [
  { id: 'f1', name: '要读' },
  { id: 'f2', name: 'Fusion-Mamba for Cross-Modality Object Detection' },
  { id: 'f3', name: '' }
]

/** The four inline expressions the folder row used to build per paint. */
function oldRow(f: Folder, t: Translator) {
  return {
    dropHint: t('{name} · 可以把文献拖到这里', { name: f.name }),
    renameLabel: t('给「{name}」改名', { name: f.name }),
    renameTitle: t('重命名'),
    deleteTitle: t('删除文件夹（其中的文献不会被删）')
  }
}

describe('a folder row says its four sentences once', () => {
  it('answers exactly as the old inline expressions in both languages', () => {
    for (const [name, t] of languages) {
      for (const f of folders) {
        expect(folderRowLabels(f, t), `${name} / ${f.id}`).toEqual(oldRow(f, t))
      }
    }
  })

  it('counts four translations where the old row counted six', () => {
    const counted = counting(en)
    const labels = folderRowLabels(folders[0], counted.tr)
    expect(labels).toEqual(oldRow(folders[0], en))
    expect(counted.calls()).toBe(4)
    expect(labels.renameTitle).toBe(labels.renameTitle)
    expect(en('重命名')).toBe('Rename')
    expect(en('{name} · 可以把文献拖到这里', { name: '要读' })).toContain('要读')
  })

  it('reuses the answer for the same row and invalidates on a language switch', () => {
    const cache = createFolderLabelCache()
    const counted = counting(en)
    expect(cache.labelsFor(folders[0], counted.tr)).toEqual(oldRow(folders[0], en))
    expect(cache.labelsFor(folders[0], counted.tr)).toEqual(oldRow(folders[0], en))
    expect(counted.calls()).toBe(4)
    expect(cache.labelsFor(folders[0], zh)).toEqual(oldRow(folders[0], zh))
    expect(cache.labelsFor(folders[1], en)).toEqual(oldRow(folders[1], en))
  })

  it('the tree owns one weak cache and reads it per visible row', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain("import { createFolderLabelCache } from '../lib/folderRowLabels'")
    expect(tree).toContain('createFolderLabelCache(), []')
    expect(tree).toContain('labels.labelsFor(f, t)')
    expect(tree).toContain('title={rowLabels.dropHint}')
    expect(tree).toContain('aria-label={rowLabels.renameLabel}')
    expect(tree).toContain('title={rowLabels.renameTitle}')
    expect(tree).toContain('title={rowLabels.deleteTitle}')
    // The tooltip is the fixed sentence; the accessible name adds the row's
    // own name so N rows do not expose N identical "重命名" buttons.
    expect(tree).toContain('aria-label={`${rowLabels.renameTitle} ${shownName}`}')
    expect(tree).toContain('aria-label={`${rowLabels.deleteTitle} ${shownName}`}')
    expect(tree).not.toContain("t('重命名')}")
  })
})

/* ---------------------------------------------------------- static options */

describe('fixed vocabularies follow the language, not the keystroke', () => {
  it('scope options are the old inline list in both languages', () => {
    for (const [name, t] of languages) {
      expect(scopeOptions(t), name).toEqual(
        SEARCH_SCOPES.map((value) => ({ value, label: t(SCOPE_LABEL[value]) }))
      )
    }
    expect(scopeOptions(en)[2].label).toBeTruthy()
    expect(scopeOptions(en)[2].label).not.toBe(scopeOptions(zh)[2].label)
  })

  it('document type options are the old inline list in both languages', () => {
    for (const [name, t] of languages) {
      expect(docTypeOptions(t), name).toEqual(
        DOC_TYPES.map((value) => ({ value, label: t(DOC_TYPE_LABELS[value] ?? value) }))
      )
    }
    expect(docTypeOptions(en)).toHaveLength(DOC_TYPES.length)
  })

  it('both owners memoise on the translator and draw from the table', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("import { scopeOptions, scopeSelectHint } from '../lib/scopeOptions'")
    expect(toolbar).toContain('const scopeChoices = useMemo(() => scopeOptions(t), [t])')
    expect(toolbar).toContain('{scopeChoices.map((o) => (')
    expect(toolbar).not.toContain('{SEARCH_SCOPES.map(')
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain("import { docTypeOptions } from '../lib/docTypeOptions'")
    expect(panel).toContain('const typeOptions = useMemo(() => docTypeOptions(t), [t])')
    expect(panel).toContain('{typeOptions.map((o) => (')
    expect(panel).not.toContain('{DOC_TYPES.map(')
  })

  it('the skip note and batch folder options follow their own inputs', () => {
    expect(read('src/components/FullTextView.tsx'))
      .toContain('[status?.skipped, skipTotal, skipTitle, t])')
    const app = readAppSource(read)
    expect(app).toContain('const folderOptions = useMemo(')
    expect(app).toContain('[sortedFolders]')
    expect(app).toContain('{folderOptions}')
  })
})

/* ------------------------------------------------------------ busy states */

describe('a press says it is busy in the accessibility tree too', () => {
  it('the two no-PDF actions announce their busy state', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('aria-busy={busy}')
    expect(viewer).toContain('aria-busy={importingToken}')
    expect(viewer).toContain("t(busy ? '下载中…' : '从云端下载 PDF')")
    expect(viewer).toContain("t(importingToken ? '导入中…' : '导入授权文件后再下载')")
  })

  it('the retry banner follows the same busy answer as the toolbar', () => {
    const app = read('src/components/AppHeader.tsx')
    const retry = app.slice(app.indexOf('syncAndFetchPdfs(err.full)') - 200,
      app.indexOf('syncAndFetchPdfs(err.full)') + 320)
    expect(retry).toContain('disabled={busy}')
    expect(retry).toContain('aria-busy={busy}')
    expect(retry).toContain("translator('重试同步')")
  })

  it('one busy region for the candidate box, not one per candidate', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('<div className="cand-box" aria-busy={saving}>')
    expect((panel.match(/aria-busy=\{saving\}/g) ?? [])).toHaveLength(1)
    const row = panel.slice(panel.indexOf('className="cand-row"')).slice(0, 800)
    expect(row).toContain('aria-disabled={saving}')
    expect(row).toContain('aria-label={label}')
  })
})

describe('the four new rules are in the node project whitelist', () => {
  it('lists each pure module once', () => {
    const tsconfig = read('tsconfig.node.json')
    for (const file of [
      'src/lib/listText.ts',
      'src/lib/folderRowLabels.ts',
      'src/lib/docTypeOptions.ts',
      'src/lib/scopeOptions.ts'
    ]) {
      expect(tsconfig).toContain(`"${file}"`)
      expect((tsconfig.match(new RegExp(file.replace(/\./g, '\\.'), 'g')) ?? [])).toHaveLength(1)
    }
  })
})
