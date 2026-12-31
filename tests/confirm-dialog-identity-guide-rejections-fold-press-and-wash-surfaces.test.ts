/**
 * A seventh pass over surfaces that outlive the press that created them:
 * a confirmation queue that could hold an unbounded number of never-settled
 * promises, a dialog reused across two destructive questions, two guide
 * callbacks whose async answers React never consumes, an expander that
 * unmounted itself under the keyboard, and the last two light-theme accent
 * washes whose small labels stayed on --fg-dim.
 *
 * Value-for-value answers first, then source-string guards at the wiring
 * points and one real relative-luminance calculation. No browser, no Electron
 * window, no real library.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createConfirmQueue, type ConfirmRequest } from '../src/lib/confirmQueue'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling } from '../shared/workQueueCeiling'
import { HITS_PER_PAPER, shownHitCount } from '../src/lib/hitGroups'
import { hitRowLabels } from '../src/lib/hitRowLabels'
import { translate } from '../src/lib/i18n'
import { isActivationKey } from '../src/lib/keyboardScope'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const req = (title: string): ConfirmRequest => ({ title })

function queue() {
  const shown: (string | null)[] = []
  const q = createConfirmQueue<ConfirmRequest>((current) =>
    shown.push(current ? current.req.title : null)
  )
  return { q, shown }
}

/* ------------------------------------------------------- bounded confirm box */

describe('the shared confirmation box has a bounded wait and one fresh identity', () => {
  it('refuses overflow as 取消 instead of leaving a promise pending', async () => {
    const { q, shown } = queue()
    const first = q.ask(req('first'))
    const waiting = Array.from({ length: DEFAULT_WORK_QUEUE_LIMIT }, (_, i) =>
      q.ask(req(`waiting-${i}`))
    )
    expect(q.size()).toBe(DEFAULT_WORK_QUEUE_LIMIT)
    expect(shown).toEqual(['first'])
    const refused = q.ask(req('overflow'))
    await expect(refused).resolves.toBe(false)
    expect(q.size()).toBe(DEFAULT_WORK_QUEUE_LIMIT)
    expect(shown).toEqual(['first'])

    q.settle(false)
    await expect(first).resolves.toBe(false)
    expect(q.current()?.req.title).toBe('waiting-0')
    // The ceiling is on the waiting array, not on the box: after a settle a
    // new question is accepted again.
    const admitted = q.ask(req('after-drain'))
    expect(q.size()).toBe(DEFAULT_WORK_QUEUE_LIMIT)
    q.clear()
    await expect(Promise.all(waiting.concat(admitted))).resolves.toEqual(
      Array.from({ length: DEFAULT_WORK_QUEUE_LIMIT + 1 }, () => false)
    )
    expect(q.size()).toBe(0)
  })

  it('uses the same ceiling rule as the other waiting queues', () => {
    expect(DEFAULT_WORK_QUEUE_LIMIT).toBe(24)
    expect(queueAtCeiling(23, DEFAULT_WORK_QUEUE_LIMIT)).toBe(false)
    expect(queueAtCeiling(24, DEFAULT_WORK_QUEUE_LIMIT)).toBe(true)
    expect(read('src/lib/confirmQueue.ts')).toContain(
      'queueAtCeiling(waiting.length, DEFAULT_WORK_QUEUE_LIMIT)'
    )
  })

  it('gives each published question its own id so React remounts the dialog', async () => {
    const { q } = queue()
    const first = q.ask(req('first'))
    const one = q.current()?.id
    const second = q.ask(req('second'))
    q.settle(true)
    await expect(first).resolves.toBe(true)
    const two = q.current()?.id
    expect(typeof one).toBe('number')
    expect(typeof two).toBe('number')
    expect(two).toBeGreaterThan(one as number)
    q.settle(false)
    await expect(second).resolves.toBe(false)
    expect(q.current()).toBe(null)
  })

  it('the renderer keys the dialog by that id and keeps the settle wiring', () => {
    const app = read('src/components/AppHeader.tsx')
    const block = app.slice(app.indexOf('{confirm && ('))
    expect(block.slice(0, 400)).toContain('key={confirm.id}')
    expect(block.slice(0, 400)).toContain('confirmQueue.current.settle(true)')
    expect(block.slice(0, 400)).toContain('confirmQueue.current.settle(false)')
    expect(read('src/components/ConfirmDialog.tsx')).toContain(
      'useDialogFocus(dialog, cancelRef)'
    )
    expect(read('src/lib/hooks/useDialogFocus.ts')).toContain('[dialog, initial]')
  })
})

/* --------------------------------------------- guide answers with no owner */

describe('the setup guide callbacks own their late rejections', () => {
  it('the post-import sync is inside a try so a failure reaches the error line', () => {
    const app = read('src/components/WorkspaceRoute.tsx')
    const block = app.slice(app.indexOf('onImportToken={async () => {'))
    expect(block.slice(0, 1400)).toContain('try {')
    expect(block.slice(0, 1400)).toContain('await syncAfterAuthorization()')
    expect(block.slice(0, 1400)).toContain('setErr(friendlyError(e, what, translator))')
    expect(block.slice(0, 1400)).toContain('tokenScope.current.mayReport(from)')
  })

  it('the sync button catches its discarded void chain', () => {
    const app = read('src/components/WorkspaceRoute.tsx')
    expect(app).toContain('onSync={() => void syncAndFetchPdfs(false).catch(')
    const block = app.slice(app.indexOf('onSync={() => void syncAndFetchPdfs(false).catch('))
    expect(block.slice(0, 200)).toContain("translator('同步失败')")
    expect(read('src/lib/i18n.ts')).toContain("'同步失败': 'Sync failed'")
  })

  it('the guide keeps its () => void props and its own error line', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain('onImportToken: () => void')
    expect(guide).toContain('onSync: () => void')
    expect(guide).toContain('onClick={onImportToken}')
    expect(guide).toContain('onClick={onSync}')
    expect(guide).toContain('className="setup-err" role="alert"')
  })
})

/* ------------------------------------------- one press that stays mounted */

describe('the two hit catalogues keep the fold press on screen', () => {
  it('the fixed fold sentence is translated once and matches the dictionary', () => {
    const zh = hitRowLabels((text, vars) => translate('zh', text, vars))
    const en = hitRowLabels((text, vars) => translate('en', text, vars))
    expect(HITS_PER_PAPER).toBe(4)
    expect(zh.foldHits).toBe('收起')
    expect(en.foldHits).toBe('Fold')
    expect(zh.moreHits(3)).toBe('还有 3 处…')
    expect(en.moreHits(3)).toBe('3 more…')
  })

  it('shownHitCount and the render condition use the same fold rule', () => {
    const folded = Array.from({ length: 9 }, (_, i) => i)
    expect(shownHitCount(new Set(), 'p', folded)).toBe(HITS_PER_PAPER)
    expect(shownHitCount(new Set(['p']), 'p', folded)).toBe(9)
    expect(shownHitCount(new Set(['p']), 'p', [1, 2])).toBe(2)
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const src = read(file)
      const listName = file.includes('FullText') ? 'list' : 'hs'
      expect(src, file).toContain(`${listName}.length > HITS_PER_PAPER && (`)
      expect(src, file).not.toContain(`${listName}.length > shownHits && (`)
    }
  })

  it('both panels answer the fold sentence and toggle the same id', () => {
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const src = read(file)
      expect(src, file).toContain('const isOpen = shownHits > HITS_PER_PAPER')
      expect(src, file).toContain('aria-expanded={isOpen}')
      expect(src, file).toContain('isOpen ? labels.foldHits : labels.moreHits(')
      expect(src, file).toContain('onClick={() => onExpand(id)}')
      expect(src, file).toContain('const onExpand = useCallback(')
      expect(src, file).toContain('if (ids.has(id)) ids.delete(id)')
      expect((src.match(/setExpanded\(\(prev\)/g) ?? [])).toHaveLength(1)
      expect(src, file).toContain('className="ft-more"')
    }
  })

  it('the notes pane already used the same mounted toggle', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('g.rows.length > RESULT_PAGE_SIZE && (')
    expect(notes).toContain("{open ? tr('收起') : tr('还有 {n} 处…'")
    expect(notes).toContain('if (ids.has(groupId)) ids.delete(groupId)')
  })

  it('the citation hotspot uses the shared repeat-aware activation rule', () => {
    const row = {}, child = {}
    expect(isActivationKey({ key: 'Enter', repeat: true, target: row, currentTarget: row })).toBe(false)
    expect(isActivationKey({ key: ' ', repeat: false, target: row, currentTarget: row })).toBe(true)
    expect(isActivationKey({ key: 'Enter', repeat: false, target: row, currentTarget: child })).toBe(false)
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('} else if (isActivationKey(e)) {')
    expect(read('src/lib/keyboardScope.ts')).toContain('!e.repeat')
  })
})

/* --------------------------------------------------- light accent washes */

const luminance = (hex: string): number => {
  const channels = hex.replace('#', '').match(/../g)!.map((part) => parseInt(part, 16) / 255)
  const [r, g, b] = channels.map((v) => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const blend = (accent: string, backdrop: string, weight: number): string => {
  const a = accent.replace('#', '').match(/../g)!.map((p) => parseInt(p, 16))
  const b = backdrop.replace('#', '').match(/../g)!.map((p) => parseInt(p, 16))
  return '#' + a.map((v, i) => Math.round(v * weight + b[i] * (1 - weight))
    .toString(16).padStart(2, '0')).join('')
}
const contrast = (fg: string, bg: string): number => {
  const a = luminance(fg), b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

describe('the two remaining accent washes re-point --fg-dim on the state', () => {
  it('the edited field name and the active tab glyphs were below 4.5:1', () => {
    const dim = '#586c83', fg = '#1c1e21', accent = '#1d6fb8'
    for (const backdrop of ['#f1f8ff', '#eef4fb', '#e9f3fd']) {
      const wash = blend(accent, backdrop, 0.10)
      expect(contrast(dim, wash)).toBeLessThan(4.5)
      expect(contrast(fg, wash)).toBeGreaterThan(4.5)
    }
  })

  it('both state rules carry the same re-point without moving the token', () => {
    const base = read('src/styles/base.css')
    expect(base.slice(base.indexOf(":root[data-theme='light']"))).toContain('--fg-dim: #586c83')
    const details = read('src/styles/details.css')
    const edited = details.slice(details.indexOf(".all-fields-row[data-edited='true'] {")).split('}')[0]
    expect(edited).toContain('--fg-dim: var(--fg);')
    expect(edited).toContain('background: var(--accent-soft)')
    expect(details).toContain('color: var(--fg-dim)')
    const panes = read('src/styles/panes.css')
    const active = panes.slice(panes.indexOf('.paper-tab.active {')).split('}')[0]
    expect(active).toContain('--fg-dim: var(--fg);')
    expect(active).toContain('background: var(--accent-soft)')
    expect(panes).toContain('color: var(--fg-dim)')
  })
})
