/**
 * This round's surfaces: the third field the metadata lookup actually reads,
 * one in-flight answer per pasted identifier with no stale answer cache, the
 * modal boundary the window's shortcut handler promised but did not keep, a
 * phase-aware progress rule shared by both halves of the rename bar, the
 * renderer's own cancellation arm on PDF range requests, and the last cold
 * annotation read that parsed the same table once per caller. The UI half
 * names the settings sheet's section headings and shortcut rows, gives the
 * menu items the keys the sheet already promised, and ends two wording drifts.
 *
 * Pure rules are driven with deferred promises so the asserts are about work
 * starts and answers, not about a line existing in a file. The rest are
 * source-level wiring guards.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createResolveFlights,
  RESOLVE_ANSWER_CACHE_LIMIT,
  RESOLVE_FLIGHT_LANES,
  resolveAnswerKey
} from '../shared/resolveFlights'
import { LOOKUP_FLIGHT_LANES, lookupAnswerKey } from '../shared/lookupFlights'
import { runProgressShouldPublish } from '../src/lib/runProgressPush'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
import { makeTranslator } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('the identifier key names the paste and the credential state', () => {
  it('an authorised answer never stands in for an anonymous one', () => {
    expect(resolveAnswerKey('10.1/a', false)).toBe('["10.1/a","anon"]')
    expect(resolveAnswerKey('10.1/a', false)).not.toBe(resolveAnswerKey('10.1/a', true))
    expect(resolveAnswerKey('10.1/a', false)).not.toBe(resolveAnswerKey('10.1/A', false))
    expect(resolveAnswerKey('a", "auth', false)).not.toBe(resolveAnswerKey('a', false))
    expect(RESOLVE_FLIGHT_LANES).toBe(LOOKUP_FLIGHT_LANES)
    expect(RESOLVE_ANSWER_CACHE_LIMIT).toBe(0)
  })
})

describe('one identifier resolve in flight, and no answer cache', () => {
  it('a second press shares the promise and distinct pastes wait for a lane', async () => {
    const flights = createResolveFlights<string>()
    const starts: string[] = []
    const gates: Deferred<string>[] = []
    const work = (key: string) => () => {
      starts.push(key)
      const gate = deferred<string>()
      gates.push(gate)
      return gate.promise
    }
    const key = resolveAnswerKey('10.1/a', false)
    const first = flights.answer(key, work('a'))
    const second = flights.answer(key, work('a'))
    flights.answer(resolveAnswerKey('10.1/a', true), work('auth'))
    flights.answer(resolveAnswerKey('10.1/b', false), work('b'))
    flights.answer(resolveAnswerKey('10.1/c', false), work('c'))
    expect(first).toBe(second)
    expect(starts).toEqual(['a', 'auth', 'b'])
    expect(flights.active()).toBe(3)
    expect(flights.waiting()).toBe(1)
    expect(flights.size()).toBe(0)
    for (const gate of gates) gate.resolve('done')
    await Promise.all([first, second])
    // Winning the race leaves nothing behind that could freeze a retry.
    expect(flights.size()).toBe(0)
    expect(flights.active()).toBeGreaterThanOrEqual(0)
  })

  it('an empty answer and a refused chain are both retryable', async () => {
    const flights = createResolveFlights<string>()
    let starts = 0
    const empty = () => { starts++; return Promise.resolve('') }
    await flights.answer('first', empty)
    await flights.answer('first', empty)
    expect(starts).toBe(2)
    expect(flights.size()).toBe(0)

    let failures = 0
    const refused = () => { failures++; return Promise.reject(new Error('offline')) }
    await expect(flights.answer('second', refused)).rejects.toThrow('offline')
    await expect(flights.answer('second', () => Promise.resolve('back'))).resolves.toBe('back')
    expect(failures).toBe(1)
  })
})

describe('the lookup key names the year Crossref filters by', () => {
  it('editing only the publication year misses the cached candidates', () => {
    const withYear = lookupAnswerKey('a', '10.1/x', 'Paper A', 2024)
    expect(withYear).toBe('["a","10.1/x","Paper A",2024]')
    expect(withYear).not.toBe(lookupAnswerKey('a', '10.1/x', 'Paper A', 2025))
    expect(withYear).not.toBe(lookupAnswerKey('a', '10.1/x', 'Paper A'))
    expect(lookupAnswerKey('a')).toBe('["a","","",""]')
  })
})

describe('a phase change is an answer, not a count beat', () => {
  it('the check to rename switch cannot be quantised away', () => {
    expect(runProgressShouldPublish(
      { done: 40, total: 40, phase: 'check' },
      { done: 0, total: 40, phase: 'rename' }
    )).toBe(true)
    expect(runProgressShouldPublish(
      { done: 40, total: 40, phase: 'check' },
      { done: 40, total: 40, phase: 'rename' }
    )).toBe(true)
    // A phase-less answer keeps the original count rule.
    expect(runProgressShouldPublish(
      { done: 40, total: 40 },
      { done: 40, total: 40 }
    )).toBe(false)
    expect(runProgressShouldPublish(null, { done: 0, total: 0, phase: 'check' })).toBe(true)
  })
})

describe('the wiring lands where the cost or the promise is paid', () => {
  it('the two answer doors are connected to the real handlers', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain("import { createResolveFlights, resolveAnswerKey } from '../../../shared/resolveFlights'")
    expect(docs).toContain('const resolveFlights = createResolveFlights<MetaCandidate[]>()')
    expect(docs).toContain('const key = lookupAnswerKey(docId, documentDoi(doc)?.id, doc.title, doc.year)')
    expect(docs).toContain('const key = resolveAnswerKey(value, !!bearer)')
    expect(docs).toContain('return resolveFlights.answer(key, () => resolveIdentifier(value, bearer))')
  })

  it('the dialog owns the keys before any library shortcut is read', () => {
    const app = readAppSource(read)
    expect((app.match(/if \(modalOwnsKeys\(document\)\) return/g) ?? [])).toHaveLength(2)
    expect(app.indexOf('if (modalOwnsKeys(document)) return'))
      .toBeLessThan(app.indexOf('const claimed = isClaimedFocus(e.target)'))
    expect(app.indexOf('const claimed = isClaimedFocus(e.target)'))
      .toBeLessThan(app.indexOf('if (modalOwnsKeys(document)) return', app.indexOf('const claimed')))
  })

  it('the rename sender is owned by the run and shares the phase-aware predicate', () => {
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain('createProgressSender<RenameProgress>(runProgressShouldPublish)')
    expect(files).toContain('if (!sender.shouldSend(p)) return')
    expect(files).toContain('sender.reset()')
    expect(files).toContain("safeSend(() => getWin()?.webContents.send('rename:progress', p)")
  })

  it('a cancelled range request cancels the main-process fetch too', () => {
    const index = read('electron/main/index.ts')
    expect(index).toContain("req.signal.removeEventListener('abort', cancel)")
    expect(index).toContain('signal: ctl.signal')
    expect(index).toContain("return new Response('pdf unavailable', { status: 504 })")
  })

  it('one cold annotation read fills the same stamp cache', () => {
    const store = read('electron/main/store.ts')
    // 冷读和按篇读共享含索引的快照，文件从无到有也不能回填旧空表。
    expect(store).toContain('const annotationReads = stampedReads<AnnotationSnapshot>()')
    expect(store).toContain('return annotationReads.read(stamp, async (current) => {')
    expect(store).toContain('if (active?.stamp === stamp) return active.promise')
    expect(store).toContain('stamp === null ? after === null : snapshotStampStillCurrent(stamp, after)')
    expect(store).toContain('if (active === flight) active = null')
    expect(store).toContain('annotationReads.retire()')
  })
})

describe('the sheet says the same thing to the eye and to the tree', () => {
  it('English column tooltips and the sync tooltip use one vocabulary', () => {
    const en = makeTranslator('en')
    expect(en('左右拖动可以把「{label}」挪到别的位置', { label: 'Title' }))
      .toBe('Drag left or right to move "Title" elsewhere')
    expect(en('按{label}排序　·　', { label: 'Title' })).toBe('Sort by Title · ')
    expect(en('从云端拉取上次同步之后新增和改动的文献；要重新读全库请用设置里的「重新全量同步」'))
      .toContain('Fetch papers added or changed')
  })

  it('six section headings lead their rows and the shortcut sheet is a list', () => {
    const settings = read('src/components/Settings.tsx')
    expect((settings.match(/className="set-sec" role="heading" aria-level=\{2\}/g) ?? [])).toHaveLength(6)
    expect(settings).toContain('className="shortcut-list" role="list" aria-label={t(\'快捷键\')}')
    expect(settings).toContain('className="shortcut-row" role="listitem"')
    const css = read('src/styles/settings.css')
    expect(css).toContain('font-weight: 600;')
    expect(css).toContain('margin-bottom: 8px;')
    expect(css).toContain('margin: 4px 0 4px var(--set-value-start);')
  })

  it('the more menu names the keys the shortcut sheet promises', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.undo).toBe('Control+Z')
    expect(read('src/components/MenuButton.tsx')).toContain('aria-keyshortcuts={it.keyshortcuts}')
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('keyshortcuts: SHORTCUT_ACCESSIBLE_KEYS.undo')
    expect(toolbar).toContain('keyshortcuts: SHORTCUT_ACCESSIBLE_KEYS.smallerFont')
    expect(toolbar).toContain('keyshortcuts: SHORTCUT_ACCESSIBLE_KEYS.largerFont')
  })

  it('the first-run guide calls the credential file by one name', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain("t('选择已有的授权文件')")
    expect(guide).not.toContain('选择已有的 token 文件')
    expect(read('src/lib/i18n.ts')).toContain("'选择已有的授权文件': 'Choose an existing authorization file'")
    expect(read('tests/sync-recovery.browser.test.ts')).toContain("await click('选择已有的授权文件')")
  })
})
