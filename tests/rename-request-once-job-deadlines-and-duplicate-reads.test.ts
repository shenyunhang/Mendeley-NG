/**
 * A seventy-third pass: a counter-shaped F2 request must be answered once,
 * the three release jobs and the CI matrix get job-level deadlines, and the
 * two remaining duplicate filesystem reads on the prebuild / release-gate
 * path share one answer. Pure rules, source guards and workflow text: no
 * browser, no Electron window, no real library, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { shouldAnswerRenameRequest } from '../src/lib/renameRequestOnce'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const tree = () => read('src/components/FolderTree.tsx')
const ci = () => read('.github/workflows/ci.yml')
const release = () => read('.github/workflows/release.yml')
const copyAssets = () => read('scripts/copy-pdf-assets.mjs')
const verifyBuild = () => read('scripts/verify-build.mjs')

describe('one F2 press owns one answer', () => {
  it('a missing request is never an answer', () => {
    expect(shouldAnswerRenameRequest(0, null)).toBe(false)
    expect(shouldAnswerRenameRequest(7, undefined)).toBe(false)
  })

  it('the first press is an answer and the same press is not one again', () => {
    expect(shouldAnswerRenameRequest(0, { id: 'f1', n: 1 })).toBe(true)
    expect(shouldAnswerRenameRequest(1, { id: 'f1', n: 1 })).toBe(false)
  })

  it('a newer counter answers even when it names the same folder', () => {
    expect(shouldAnswerRenameRequest(1, { id: 'f1', n: 2 })).toBe(true)
    expect(shouldAnswerRenameRequest(2, { id: 'f1', n: 3 })).toBe(true)
  })

  it('a lower, equal, fractional or non-finite counter is stale', () => {
    expect(shouldAnswerRenameRequest(5, { id: 'f1', n: 4 })).toBe(false)
    expect(shouldAnswerRenameRequest(5, { id: 'f1', n: 5 })).toBe(false)
    expect(shouldAnswerRenameRequest(0, { id: 'f1', n: 1.5 })).toBe(false)
    expect(shouldAnswerRenameRequest(0, { id: 'f1', n: Infinity })).toBe(false)
    expect(shouldAnswerRenameRequest(0, { id: 'f1', n: NaN })).toBe(false)
    expect(shouldAnswerRenameRequest(0, { id: 'f1', n: Number.MAX_SAFE_INTEGER + 2 })).toBe(false)
  })

  it('the id is not part of the consumption rule, only the sequence is', () => {
    expect(shouldAnswerRenameRequest(2, { id: 'another', n: 3 })).toBe(true)
    expect(shouldAnswerRenameRequest(2, { id: 'another', n: 2 })).toBe(false)
  })

  it('a safe integer well past the first press still answers', () => {
    expect(shouldAnswerRenameRequest(Number.MAX_SAFE_INTEGER - 1, {
      id: 'f1', n: Number.MAX_SAFE_INTEGER
    })).toBe(true)
  })
})

describe('the tree claims the counter on the successful arm only', () => {
  it('the pure rule is imported and the remembered number starts at zero', () => {
    const src = tree()
    expect(src).toContain("import { shouldAnswerRenameRequest } from '../lib/renameRequestOnce'")
    expect(src).toContain('const answeredRename = useRef(0)')
  })

  it('the effect keeps the cold-start dependency and its original row gate', () => {
    const src = tree()
    expect(src).toContain('}, [renameRequest, folders])')
    expect(src).toContain('const f = folders.find((x) => x.id === renameRequest.id)')
    expect(src).toContain('if (!shownRows.some((r) => r.folder.id === f.id)) return')
    expect(src).toContain('`shownRows` is deliberately not a dependency')
    expect(src).toContain('if (!renameRequest) return')
  })

  it('the pending-request gate sits between the null check and the folder lookup', () => {
    const src = tree()
    const gate = 'if (!shouldAnswerRenameRequest(answeredRename.current, renameRequest)) return'
    expect(src).toContain(gate)
    expect(src.indexOf('if (!renameRequest) return')).toBeLessThan(src.indexOf(gate))
    expect(src.indexOf(gate)).toBeLessThan(src.indexOf('const f = folders.find('))
  })

  it('the counter is claimed after both early exits and before the box opens', () => {
    const src = tree()
    const effect = src.slice(src.indexOf('shouldAnswerRenameRequest(answeredRename.current'), src.indexOf('}, [renameRequest, folders])'))
    expect(effect).toContain('answeredRename.current = renameRequest.n')
    const claim = effect.indexOf('answeredRename.current = renameRequest.n')
    expect(effect.indexOf('if (!f) return')).toBeLessThan(claim)
    expect(effect.indexOf('if (!shownRows.some(')).toBeLessThan(claim)
    expect(claim).toBeLessThan(effect.indexOf('setDraft(f.name)'))
    expect(claim).toBeLessThan(effect.indexOf('setEditing(f.id)'))
  })

  it('the focus handoff and the roving tab stop are untouched', () => {
    const src = tree()
    expect(src).toContain('if (!handed) treeRef.current?.focus()')
    expect(src).toContain('}, [editing])')
    expect(src).toContain('const rovingId = rovingTreeId(activeSearch, selected, savedIds, shownFolderIds)')
  })

  it('the new pure rule is listed in the node typecheck project', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/renameRequestOnce.ts"')
  })
})

describe('every hosted job has a bounded wait', () => {
  it('the three-platform CI matrix has one deadline', () => {
    const src = ci()
    expect(src).toContain('timeout-minutes: 45')
    expect((src.match(/timeout-minutes:/g) ?? [])).toHaveLength(1)
    expect(src.indexOf('timeout-minutes: 45')).toBeLessThan(src.indexOf('- name: Run tests'))
  })

  it('the gate deadline comes before its outputs and steps', () => {
    const src = release()
    const gate = src.slice(src.indexOf('\n  gate:'), src.indexOf('\n  package:'))
    expect(gate).toContain('timeout-minutes: 30')
    expect(gate.indexOf('timeout-minutes: 30')).toBeLessThan(gate.indexOf('outputs:'))
  })

  it('the package deadline still outlasts the installer watchdog', () => {
    const src = release()
    const job = src.slice(src.indexOf('\n  package:'), src.indexOf('\n  publish:'))
    expect(job).toContain('timeout-minutes: 60')
    expect(job).toContain('node scripts/package-installer.mjs ${{ matrix.platform }}')
    expect(60).toBeGreaterThan(45)
  })

  it('the write-token publish job has its own deadline', () => {
    const src = release()
    const publish = src.slice(src.indexOf('\n  publish:'))
    expect(publish).toContain('permissions:')
    expect(publish).toContain('contents: write')
    expect(publish).toContain('timeout-minutes: 30')
    expect(publish.indexOf('timeout-minutes: 30')).toBeLessThan(publish.indexOf('steps:'))
  })

  it('the release workflow declares exactly three job deadlines', () => {
    expect((release().match(/timeout-minutes:/g) ?? [])).toHaveLength(3)
  })
})

describe('the prebuild and release gate stop reading the same answer twice', () => {
  it('the asset mirror counts the set it already mirrored', () => {
    const src = copyAssets()
    expect(src).toContain('const count = wanted.size')
    expect(src).not.toContain('const count = fs.readdirSync(target).length')
    expect((src.match(/fs\.readdirSync\(/g) ?? [])).toHaveLength(2)
    expect(src).toContain("console.log(`copied ${name} (${count} files) -> ${path.relative(root, target)}`)")
  })

  it('the copy script still removes stale entries before mirroring', () => {
    const src = copyAssets()
    expect(src).toContain('fs.rmSync(path.join(target, entry), { recursive: true, force: true })')
    expect(src.indexOf('const wanted = new Set(fs.readdirSync(source))'))
      .toBeLessThan(src.indexOf('fs.cpSync(source, target'))
    expect(src.indexOf('fs.cpSync(source, target')).toBeLessThan(src.indexOf('const count = wanted.size'))
  })

  it('verify-build has one absolute-path cache for its two readers', () => {
    const src = verifyBuild()
    expect(src).toContain('const sourceCache = new Map()')
    expect(src).toContain('const readSource = (full) => {')
    expect(src).toContain('if (sourceCache.has(full)) return sourceCache.get(full)')
    expect(src).toContain('sourceCache.set(full, src)')
    expect(src).toContain("const mainIndex = readSource(path.join(root, 'electron', 'main', 'index.ts'))")
    expect(src).toContain('mainSources.push(readSource(full))')
    expect((src.match(/fs\.readFileSync\(full, 'utf8'\)/g) ?? [])).toHaveLength(1)
  })

  it('the bounded walk and the three-way contract keep their original shape', () => {
    const src = verifyBuild()
    expect(src).toContain('const MAX_VERIFY_BUILD_DIRS = 512')
    expect(src).toContain('const MAX_VERIFY_BUILD_SOURCES = 1024')
    expect(src).toContain('while (pending.length > 0) {')
    expect(src).toContain('const mainSrc = mainSources.join(')
    expect(src).toContain('const handles = collectChannels(mainSrc,')
    expect(src.indexOf('const mainSrc = mainSources.join(')).toBeLessThan(src.indexOf('const handles = collectChannels('))
  })
})
