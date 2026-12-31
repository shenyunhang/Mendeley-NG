/**
 * A highlight is one small edit, a focus ring has to be visible on white
 * paper, a drag has to end when the window loses the pointer, and a batch
 * download lane has to have a clock.
 *
 * The scoped edit rules are checked against the exact whole-table transforms
 * the renderer used to run, so the answer is known unchanged on both the
 * scoped slice and the whole-table fallback. Everything that needs a live
 * window, an Electron main process or a CSS engine is a source guard, in the
 * style of the rest of the suite; the contrast numbers are computed from the
 * real theme tokens.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  annotationEditRemoved,
  applyAnnotationEdit,
  isAnnotationEditAllowed,
  scopedAnnotationRows,
  MAX_ANNOTATION_EDIT_BOXES,
  MAX_ANNOTATION_EDIT_COLOR,
  MAX_ANNOTATION_EDIT_ID_LENGTH,
  MAX_ANNOTATION_EDIT_TEXT,
  type AnnotationEdit
} from '../shared/annotationEdit'
import { editAnnotations } from '../src/lib/editAnnotations'
import { IPC_LOCAL_WRITE_TIMEOUT_MS, IPC_PDF_DOWNLOAD_TIMEOUT_MS } from '../src/lib/timing'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import type { Annotation } from '../shared/types'
import { MAX_NOTE_TEXT } from '../shared/ipcInputCaps'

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

/** A clock whose timers only fire when a test says so. */
function fakeClock() {
  let current = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let nextHandle = 1
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => {
      cleared++
      timers.delete(handle as number)
    }
  }
  return {
    clock,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    },
    pending: () => timers.size,
    cleared: () => cleared
  }
}

function mark(id: string, docId: string, color = '#ffd54a'): Annotation {
  return {
    id,
    docId,
    page: 3,
    type: 'highlight',
    color,
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
    pos: [{ page: 3, x: 60, y: 700, w: 180, h: 12 }],
    text: 'words ' + id,
    created: '2026-01-01T00:00:00.000Z'
  }
}

/** The four transforms the reader used to run over the whole table. */
function oldRule(all: Annotation[], edit: AnnotationEdit): Annotation[] {
  switch (edit.kind) {
    case 'add': return [...all, edit.annotation]
    case 'remove': return all.filter((a) => a.id !== edit.id)
    case 'color': return all.map((a) => (a.id === edit.id ? { ...a, color: edit.color } : a))
    case 'note': return all.map((a) => (a.id === edit.id ? { ...a, note: edit.text } : a))
  }
}

const sample: Annotation[] = [
  mark('a1', 'paper-a'),
  mark('b1', 'paper-b'),
  mark('a2', 'paper-a', '#7cc7f5'),
  mark('c1', 'paper-c'),
  mark('a3', 'paper-a')
]

describe('one edit answers exactly what the old whole-table transform answered', () => {
  it('the rule matches on the scoped slice, the whole table and an empty table', () => {
    const edits: AnnotationEdit[] = [
      { kind: 'add', docId: 'paper-a', annotation: mark('a4', 'paper-a') },
      { kind: 'remove', docId: 'paper-a', id: 'a2' },
      { kind: 'remove', docId: 'paper-a', id: 'not-there' },
      { kind: 'color', docId: 'paper-b', id: 'b1', color: '#62d3c4' },
      { kind: 'color', docId: 'paper-a', id: 'a1', color: '#ffd54a' },
      { kind: 'note', docId: 'paper-c', id: 'c1', text: 'a note' },
      { kind: 'note', docId: 'paper-c', id: 'c1', text: '' }
    ]
    for (const edit of edits) {
      for (const rows of [sample, sample.filter((a) => a.docId === edit.docId), []]) {
        // The scoped answer a mutator returns must be pure: the rows handed
        // to it are the private chain head's rows, so they cannot be edited.
        const snapshot = rows.map((a) => ({ ...a }))
        expect(applyAnnotationEdit(rows, edit)).toEqual(oldRule(rows, edit))
        expect(rows).toEqual(snapshot)
      }
    }
  })

  it('an unchanged colour or note answers with the very same array', () => {
    const before = sample.slice()
    expect(applyAnnotationEdit(before, { kind: 'color', docId: 'paper-a', id: 'a1', color: '#ffd54a' }))
      .toBe(before)
    expect(applyAnnotationEdit(before, { kind: 'note', docId: 'paper-a', id: 'not-there', text: 'x' }))
      .toBe(before)
    const changed = applyAnnotationEdit(before, { kind: 'color', docId: 'paper-a', id: 'a1', color: '#fff' })
    expect(changed).not.toBe(before)
    expect(before[0]!.color).toBe('#ffd54a')
    expect(changed[0]!.color).toBe('#fff')
  })

  it('the removal and the answer rows are the same filter the reader used', () => {
    const edit: AnnotationEdit = { kind: 'remove', docId: 'paper-a', id: 'a2' }
    expect(annotationEditRemoved(sample, edit)).toEqual(sample.find((a) => a.id === 'a2'))
    expect(annotationEditRemoved(sample, { kind: 'color', docId: 'paper-a', id: 'a1', color: '#fff' }))
      .toBeNull()
    for (const answer of [sample, applyAnnotationEdit(sample, edit), []]) {
      expect(scopedAnnotationRows(answer, 'paper-a'))
        .toEqual(answer.filter((a) => a && a.docId === 'paper-a'))
    }
  })
})

describe('the edit intent is bounded where it crosses IPC', () => {
  it('accepts real reader gestures and refuses malformed ones', () => {
    const base = { docId: 'paper-a' }
    expect(isAnnotationEditAllowed({ ...base, kind: 'add', annotation: mark('a4', 'paper-a') })).toBe(true)
    expect(isAnnotationEditAllowed({ ...base, kind: 'remove', id: 'a1' })).toBe(true)
    expect(isAnnotationEditAllowed({ ...base, kind: 'color', id: 'a1', color: '#fff' })).toBe(true)
    expect(isAnnotationEditAllowed({ ...base, kind: 'note', id: 'a1', text: '' })).toBe(true)
    for (const bad of [
      null, undefined, 'remove', [], { ...base, kind: 'replace', id: 'a1' },
      { ...base, kind: 'remove' },
      { ...base, kind: 'remove', id: '' },
      { ...base, kind: 'remove', id: 'x'.repeat(MAX_ANNOTATION_EDIT_ID_LENGTH + 1) },
      { kind: 'remove', docId: 'x'.repeat(MAX_ANNOTATION_EDIT_ID_LENGTH + 1), id: 'a1' },
      { ...base, kind: 'color', id: 'a1', color: 'x'.repeat(MAX_ANNOTATION_EDIT_COLOR + 1) },
      { ...base, kind: 'note', id: 'a1', text: 'x'.repeat(MAX_NOTE_TEXT + 1) },
      { ...base, kind: 'add', annotation: null },
      { ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), docId: 'paper-b' } },
      { ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), page: Number.NaN } },
      { ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), rects: { x: 1 } } },
      { ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), pos: [{ page: 'three' }] } },
      { ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), text: 'x'.repeat(MAX_ANNOTATION_EDIT_TEXT + 1) } },
      { ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), color: 3 } }
    ]) expect(isAnnotationEditAllowed(bad)).toBe(false)
    const boxes = Array.from({ length: MAX_ANNOTATION_EDIT_BOXES }, () => ({ x: 0, y: 0, w: 1, h: 1 }))
    expect(isAnnotationEditAllowed({ ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), rects: boxes } })).toBe(true)
    expect(isAnnotationEditAllowed({ ...base, kind: 'add', annotation: { ...mark('a4', 'paper-a'), rects: [...boxes, { x: 0, y: 0, w: 1, h: 1 }] } })).toBe(false)
  })

  it('a stalled edit rejects with advice that does not blame the network', async () => {
    const fake = fakeClock()
    const api = { editAnnotations: () => new Promise<never>(() => {}) }
    const pending = editAnnotations(
      { kind: 'remove', docId: 'paper-a', id: 'a1' },
      api,
      IPC_LOCAL_WRITE_TIMEOUT_MS,
      fake.clock
    )
    let caught: unknown = null
    void pending.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(IPC_LOCAL_WRITE_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('IPC 未在')
    expect(classifyActionFailure(caught)).toBe('other')
    expect(friendlyError(caught, '保存高亮失败')).toContain('稍后重试')
    expect(fake.pending()).toBe(0)
  })

  it('a fast edit answers with the paper rows and clears its ceiling', async () => {
    const fake = fakeClock()
    const seen: AnnotationEdit[] = []
    const rows = sample.filter((a) => a.docId === 'paper-a')
    const api = {
      editAnnotations: async (edit: AnnotationEdit) => {
        seen.push(edit)
        return { rows, removed: null }
      }
    }
    const edit: AnnotationEdit = { kind: 'color', docId: 'paper-a', id: 'a1', color: '#fff' }
    expect(await editAnnotations(edit, api, IPC_LOCAL_WRITE_TIMEOUT_MS, fake.clock))
      .toEqual({ rows, removed: null })
    expect(seen).toEqual([edit])
    expect(fake.pending()).toBe(0)
    expect(fake.cleared()).toBe(1)
  })

  it('the channel is named in the contract, the preload, the handler and the hook', () => {
    expect(read('src/global.d.ts')).toContain('editAnnotations: (edit: AnnotationEdit) => Promise<AnnotationEditAnswer>')
    expect(read('electron/preload/index.ts')).toContain("ipcRenderer.invoke('annotations:edit', edit)")
    expect(read('electron/main/ipc/marks.ts')).toContain("ipcMain.handle('annotations:edit'")
    expect(read('electron/main/ipc/marks.ts')).toContain('if (!isAnnotationEditAllowed(edit))')
    expect(read('electron/main/ipc/marks.ts')).toContain('}, edit.docId)')
    expect(read('electron/main/ipc/marks.ts')).toContain('return { rows: scopedAnnotationRows(answer, edit.docId), removed }')
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('await editAnnotations(edit)')
    expect((hook.match(/enqueueEdit\(\{/g) ?? [])).toHaveLength(5)
    expect(hook).toContain("kind: 'add'")
    expect(hook).toContain("kind: 'remove'")
    expect(hook).toContain("kind: 'color'")
    expect(hook).toContain("kind: 'note'")
    // The manual sync still holds the same queue with its whole-table transform.
    expect(hook).toContain('const run = enqueueWrite(')
    expect(hook).toContain('writeQueue.current.then(run, run).catch(')
    expect(read('tsconfig.node.json')).toContain('"src/lib/editAnnotations.ts"')
  })
})

describe('a focus indicator on white paper clears WCAG 1.4.11', () => {
  const luminance = (hex: string): number => {
    const h = hex.replace('#', '')
    const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    const [r, g, b] = rgb.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi! + 0.05) / (lo! + 0.05)
  }
  const token = (css: string, name: string): string => {
    const m = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
    if (!m) throw new Error('missing ' + name)
    return m[1]!
  }
  const themes = () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    return [css.slice(0, split), css.slice(split)]
  }

  it('the paper token beats 3:1 where the chrome tokens really did fail', () => {
    for (const theme of themes()) {
      expect(ratio(token(theme, 'paper-ring'), '#ffffff')).toBeGreaterThanOrEqual(3)
    }
    const dark = themes()[0]!
    // The old 1px accent outline and the chrome focus ring on white paper.
    // The light theme's own accent is already dark enough; the detector is
    // about the dark theme's ice blue, which was the actual failure.
    expect(ratio(token(dark, 'accent'), '#ffffff')).toBeLessThan(3)
    expect(ratio(token(dark, 'focus-ring'), '#ffffff')).toBeLessThan(3)
  })

  it('every paper overlay uses the solid token, and links and citations press back', () => {
    const tree = read('src/styles/tree-actions.css')
    const guide = read('src/styles/first-run.css')
    const pdf = read('src/styles/pdf.css')
    const rule = (css: string, marker: string) => css.slice(css.indexOf(marker), css.indexOf('}', css.indexOf(marker)) + 1)
    for (const [css, marker] of [
      [tree, '.pdf-link:focus-visible {'],
      [guide, '.cite-hot:focus-visible {'],
      [pdf, '.ann-hit:focus-visible {']
    ] as [string, string][]) {
      expect(rule(css, marker)).toContain('outline: 2px solid var(--paper-ring)')
      expect(rule(css, marker)).not.toContain('var(--focus-ring)')
      expect(rule(css, marker)).not.toContain('var(--accent)')
    }
    expect(rule(tree, '.pdf-link:active {')).toContain('color-mix(in srgb, var(--accent) 28%, transparent)')
    expect(rule(guide, '.cite-hot:active {')).toContain('color-mix(in srgb, var(--accent) 28%, transparent)')
  })
})

describe('a lost pointer and a lost channel cannot hold a lane', () => {
  it('the drag ends on blur, pointercancel and a buttonless move', () => {
    const hook = read('src/lib/useDragX.ts')
    expect(hook).toContain('if (!(e.buttons & 1)) {')
    expect(hook).toContain("window.addEventListener('blur', up)")
    expect(hook).toContain("window.addEventListener('pointercancel', up)")
    expect(hook).toContain("window.removeEventListener('blur', up)")
    expect(hook).toContain("window.removeEventListener('pointercancel', up)")
    expect(hook.indexOf("window.addEventListener('blur', up)"))
      .toBeLessThan(hook.indexOf('document.body.classList.add'))
    expect(read('src/styles/panes.css')).toContain('body.resizing')
  })

  it('every batch download lane has the same ceiling as the import pool', () => {
    const app = readAppSource(read)
    const block = app.slice(app.indexOf('const work = async () => {', app.indexOf('const batchDownload')), app.indexOf('const pool = Promise.all(Array.from({ length: lanes }, work))'))
    expect(block).toContain('raceWithTimeout(')
    expect(block).toContain('window.api.downloadPdf(d.id),')
    expect(block).toContain('IPC_PDF_DOWNLOAD_TIMEOUT_MS')
    expect(block).not.toContain('await window.api.downloadPdf(d.id)')
    expect(IPC_PDF_DOWNLOAD_TIMEOUT_MS).toBeGreaterThan(0)
    expect(app).toContain('IPC_PDF_DOWNLOAD_TIMEOUT_MS')
  })
})
