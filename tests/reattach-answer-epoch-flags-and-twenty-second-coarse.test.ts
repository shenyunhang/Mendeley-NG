/**
 * The five surfaces this pass closed.
 *
 * - `pdf:reattach` answered with a whole-table cache snapshot and `pickDir`
 *   replaced `lib.docs` with it, erasing every local edit made during the
 *   thirty-second window. `applyReattachAnswer` narrows that answer to the
 *   one field it owns.
 * - `App.setFlags` merged the cloud's whole-row reply into the row captured
 *   at press time and then replaced the current row with it.
 * - The 全文 button's `ftStatus()` read was the fifth status door and the
 *   only one that never claimed `statusReadEpoch`.
 * - `flagsBusy` was missing from the details pane's document-switch reset,
 *   and `doc:trash` was the last IPC mutator to filter the whole table.
 * - The twenty-second coarse pass raises the remaining text fields on the
 *   generic ~29px input baseline to 44px on touch screens.
 *
 * The answer rule, the row rule, the epoch model and the indexed removal are
 * pure. The rest are source-level guards for the wiring, CSS, the tsconfig
 * whitelist and the handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { applyReattachAnswer } from '../src/lib/reattachAnswer'
import { patchedRow } from '../shared/patchedRow'
import { createFtStatusReadEpoch } from '../src/lib/ftStatusRead'
import { createLibraryWriteDraft } from '../shared/libraryWriteDraft'
import type { Doc } from '../shared/types'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const row = (id: string, extra: Partial<Doc> = {}): Doc => ({ id, title: id, ...extra })

describe('a reattach answer owns localPdf and nothing else', () => {
  it('an empty answer leaves the very same array on screen', () => {
    const current = [row('a', { localPdf: 'old/a.pdf' })]
    expect(applyReattachAnswer(current, [])).toBe(current)
  })

  it('only the answered ids get the new path, in the current order', () => {
    const current = [
      row('a', { starred: false, localPdf: 'old/a.pdf' }),
      row('b', { tags: ['kept'], localPdf: 'old/b.pdf' }),
      row('c', { starred: true })
    ]
    const proposed = [
      row('c', { starred: false, localPdf: 'new/c.pdf' }),
      row('a', { starred: false, localPdf: 'new/a.pdf' }),
      row('extra', { localPdf: 'new/extra.pdf' })
    ]
    const next = applyReattachAnswer(current, proposed)
    expect(next.map((d) => d.id)).toEqual(['a', 'b', 'c'])
    expect(next[0]).toEqual({ ...current[0], localPdf: 'new/a.pdf' })
    expect(next[1]).toBe(current[1])
    expect(next[2]).toEqual({ ...current[2], localPdf: 'new/c.pdf' })
    expect(next).not.toBe(current)
  })

  it('a star or a restored row written during the listing survives', () => {
    const current = [row('a', { starred: true, tags: ['new'], folder_uuids: ['f'] })]
    const stale = [row('a', { starred: false, tags: ['old'], localPdf: undefined })]
    const next = applyReattachAnswer(current, stale)
    expect(next[0]).toEqual({
      ...current[0],
      localPdf: undefined
    })
    expect(next[0]!.starred).toBe(true)
    expect(next[0]!.tags).toEqual(['new'])
    expect(next[0]!.folder_uuids).toEqual(['f'])
  })

  it('an answered row with no path clears the old one', () => {
    const current = [row('a', { localPdf: 'old/a.pdf' })]
    const next = applyReattachAnswer(current, [row('a')])
    expect(next[0]!.localPdf).toBeUndefined()
    expect(current[0]!.localPdf).toBe('old/a.pdf')
  })

  it('an unchanged answer is the same array and never resurrects a missing row', () => {
    const current = [row('a', { localPdf: 'new/a.pdf' }), row('restored')]
    const proposed = [row('a', { localPdf: 'new/a.pdf' })]
    expect(applyReattachAnswer(current, proposed)).toBe(current)
    expect(current).toHaveLength(2)
  })

  it('the last answer for a repeated id wins, as an id index does', () => {
    const current = [row('a')]
    const next = applyReattachAnswer(current, [row('a', { localPdf: 'one' }), row('a', { localPdf: 'two' })])
    expect(next[0]!.localPdf).toBe('two')
  })
})

describe('a late whole-row flag answer merges into the current row', () => {
  it('the old captured-row model rolls back newer local fields', () => {
    const atPress = row('a', { starred: false, tags: ['old'], localPdf: 'old/a.pdf' })
    const onScreen = { ...atPress, starred: true, tags: ['new'], folder_uuids: ['f'] }
    // The cloud echoes its own fields, not the locally managed folder_uuids
    // or localPdf, and knows nothing about the tag edit made afterwards.
    const cloudReply = row('a', { starred: true, last_modified: 'later' })
    const merged = { ...atPress, ...cloudReply }
    expect(merged.tags).toEqual(['old'])
    expect(merged.folder_uuids).toBeUndefined()
    expect(merged.localPdf).toBe('old/a.pdf')
    expect(patchedRow(onScreen, cloudReply).tags).toEqual(['new'])
    expect(patchedRow(onScreen, cloudReply).folder_uuids).toEqual(['f'])
    expect(patchedRow(onScreen, cloudReply).localPdf).toBe('old/a.pdf')
    expect(patchedRow(onScreen, cloudReply).last_modified).toBe('later')
  })

  it('an identical answer hands back the row itself', () => {
    const onScreen = row('a', { starred: true, tags: ['x'] })
    expect(patchedRow(onScreen, { ...onScreen })).toBe(onScreen)
  })

  it('a missing local row is the reply itself', () => {
    const reply = row('a', { starred: true })
    expect(patchedRow(undefined, reply)).toEqual(reply)
  })
})

describe('the fifth status door obeys the same read epoch', () => {
  it('a progress publication while the read is in flight makes it stale', () => {
    const epoch = createFtStatusReadEpoch()
    const claim = epoch.claim()
    expect(epoch.isCurrent(claim)).toBe(true)
    epoch.observe()
    expect(epoch.isCurrent(claim)).toBe(false)
  })

  it('a newer one-off read and leaving the pane both void the older claim', () => {
    const epoch = createFtStatusReadEpoch()
    const first = epoch.claim()
    const second = epoch.claim()
    expect(epoch.isCurrent(first)).toBe(false)
    expect(epoch.isCurrent(second)).toBe(true)
    epoch.invalidate()
    expect(epoch.isCurrent(second)).toBe(false)
  })

  it('an answer that arrives before anything published is still current', () => {
    const epoch = createFtStatusReadEpoch()
    const claim = epoch.claim()
    expect(epoch.isCurrent(claim)).toBe(true)
    expect(epoch.isCurrent(claim + 1)).toBe(false)
  })
})

describe('trashing one row uses the indexed draft', () => {
  it('removes by id, counts one write and never rebuilds the index twice for a miss', () => {
    const lib = { docs: [row('a'), row('b'), row('c')], folders: [] }
    const draft = createLibraryWriteDraft(lib)
    expect(draft.removeDoc('b')).toBe(true)
    expect(lib.docs.map((d) => d.id)).toEqual(['a', 'c'])
    expect(draft.writes()).toBe(1)
    expect(draft.removeDoc('missing')).toBe(false)
    expect(draft.writes()).toBe(1)
    expect(draft.indexOfDoc('c')).toBe(1)
  })
})

describe('wiring, the touch pass and the recorded conventions', () => {
  const app = () => readAppSource(read)
  const toolbar = () => read('src/components/Toolbar.tsx')
  const panel = () => read('src/components/DetailsPanel.tsx')
  const docs = () => read('electron/main/ipc/docs.ts')
  const css = () => read('src/styles/first-run.css')
  const handoff = () => read('HANDOFF.md')

  it('the reattach answer is narrowed at its only call site', () => {
    expect(app()).toContain("import { applyReattachAnswer } from '../reattachAnswer'")
    expect(app()).toContain('const docs = applyReattachAnswer(l.docs, reattached)')
    expect(app()).toContain('return docs === l.docs ? l : { ...l, docs }')
    expect(app()).not.toContain('docs: reattached')
  })

  it('the flag answer merges into the current row', () => {
    expect(app()).toContain("import { applyDetailsAnswer } from '../../../shared/detailsAnswer'")
    expect(app()).toContain('const docs = applyDetailsAnswer(l.docs, updated)')
    expect(app()).toContain('return docs === l.docs ? l : { ...l, docs }')
    expect(app()).not.toContain('const merged = { ...d, ...updated }')
  })

  it('the toolbar claims the epoch and keeps both existing gates', () => {
    expect(app()).toContain('statusReadEpoch={statusReadEpoch}')
    expect(toolbar()).toContain('statusReadEpoch: FtStatusReadEpoch')
    expect(toolbar()).toContain('const statusClaim = p.statusReadEpoch.claim()')
    expect(toolbar()).toContain('if (!p.statusReadEpoch.isCurrent(statusClaim)) return')
    expect(toolbar()).toContain('if (!belongsHere()) return')
    expect(toolbar()).toContain('if (belongsHere()) p.onErr(')
    expect(toolbar()).toContain('window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,')
    expect(toolbar()).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
  })

  it('the document-switch reset covers both PATCH gates', () => {
    const effect = panel().slice(
      panel().indexOf('useEffect(() => {\n    const next = formFromDoc(doc)'),
      panel().indexOf('}, [doc])')
    )
    expect(effect).toContain('setFolderBusy(false)')
    expect(effect).toContain('setFlagsBusy(false)')
    expect(effect).toContain('setSaving(false)')
    const setFlags = panel().slice(
      panel().indexOf('const setFlags = async'),
      panel().indexOf('const saveTags')
    )
    expect(setFlags).toContain('if (scope.current.isCurrent(id, at)) setFlagsBusy(false)')
  })

  it('doc:trash is the last indexed single-row removal', () => {
    expect(docs()).toContain('draft.removeDoc(id)')
    expect(docs()).not.toContain('lib.docs = lib.docs.filter((d) => d.id !== id)')
    expect(docs()).toContain('await queueLibraryWrite((lib) => {')
  })

  it('the twenty-second coarse pass grows only text fields on touch', () => {
    const coarse = css().slice(css().indexOf('@media (pointer: coarse)'))
    const added = coarse.slice(coarse.indexOf('/* Twenty-second pass'))
    const rule = added.slice(added.indexOf('.setup-id,'), added.indexOf('}') + 1)
    expect(added).toContain('/* Twenty-second pass')
    expect(rule).toContain('.field input,')
    expect(rule).toContain('.notes-filter input,')
    expect(rule).toContain('.pane-search input,')
    expect(rule).toContain('.folder-row input.rename {')
    expect(rule).toContain('min-height: 44px;')
    expect(rule).not.toContain('min-width')
    const mouse = css().slice(0, css().indexOf('@media (pointer: coarse)'))
    expect(mouse).not.toContain('.notes-filter input')
    expect(mouse).not.toContain('/* Twenty-second pass')
  })

  it('the pure module is in the Node whitelist and the handoff records the pass', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/reattachAnswer.ts"')
    // The convention list keeps growing; fixed 6000-, 12000-, 18000-,
    // 32000-, 40000-, 44000- and 56000-character windows all fell off the front as
    // later passes appended their notes before §9. Read the tail of §8.11
    // with generous headroom.
    const notes = handoff().slice(handoff().lastIndexOf('## 9. 当前的取舍与边界') - 64000)
    expect(notes).toContain('applyReattachAnswer')
    expect(notes).toContain('statusReadEpoch')
    expect(notes).toContain('draft.removeDoc(id)')
    expect(notes).toContain('第二十二批 coarse 触控')
  })
})
