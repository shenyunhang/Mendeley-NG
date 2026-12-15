import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { parallelInOrder } from '../src/lib/parallelInOrder'
import { translate, translatedKeys } from '../src/lib/i18n'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

describe('the manual annotation sync', () => {
  const hook = read('src/lib/hooks/usePdfAnnotations.ts')

  it('bounds the uploads and keeps the answers in the asked order', async () => {
    const LANES = 3
    let inFlight = 0
    let peak = 0
    const ids = Array.from({ length: 20 }, (_, i) => i)
    const answers = await parallelInOrder(ids, LANES, async (i) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, (20 - i) % 4))
      inFlight--
      // one upload fails; the hook's worker absorbs it so the highlight
      // stays local-only and the rest of the batch still runs
      if (i === 7) return null
      return i === 3 ? null : { id: `cloud-${i}` }
    })
    expect(peak).toBe(LANES)
    expect(answers).toHaveLength(20)
    expect(answers[3]).toBeNull()
    expect(answers[7]).toBeNull()
    expect(answers[19]).toEqual({ id: 'cloud-19' })
    expect(answers.map((a, i) => (a ? a.id : null)))
      .toEqual(ids.map((i) => (i === 3 || i === 7 ? null : `cloud-${i}`)))
  })

  it('still holds the write queue and still answers with the true counts', () => {
    expect(hook).toContain('const run = enqueueWrite(')
    expect(hook).toContain('const saved = await deadline.race(run)')
    expect(hook).toContain('if (!saved) {')
    expect(hook).toContain('const docHash = takeSettled(await hashReady)')
    expect(hook).toContain('hash = docHash')
    expect(hook).toContain('SYNC_PUSH_LANES')
    expect(hook).toContain('parallelInOrder(localOnly, SYNC_PUSH_LANES')
    expect(hook).toContain('r.a.remoteId = r.id')
    expect(hook).toContain('pushed++')
    expect(hook).toContain("statusLine('云端 {n} 条 · 新上传 {pushed} 条'")
    expect(hook).toContain("statusLine('云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去'")
    expect(hook).toContain('failed++')
    expect(translatedKeys()).toContain('云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去')
  })

  it('reports at most ten intermediate steps for a long upload', () => {
    expect(hook).toContain('SYNC_PROGRESS_STEPS = 10')
    expect(hook).toContain('const every = progressEveryCeil(total, SYNC_PROGRESS_STEPS)')
    expect(hook).toContain('shouldPublishIntermediateProgress(attempted, total, every)')
    expect(hook).toContain("statusLine('正在与云端同步… 已处理 {done}/{total} 条'")
    expect(hook).toContain('attempted++')
    expect(hook).toContain('reportStep()')
    expect(hook).toContain('} finally {')
    const key = '正在与云端同步… 已处理 {done}/{total} 条'
    expect(translatedKeys()).toContain(key)
    expect(translate('en', key, { done: 6, total: 30 })).toBe('Syncing with the cloud… 6 of 30 handled')
    expect(translate('zh', key, { done: 6, total: 30 })).toBe('正在与云端同步… 已处理 6/30 条')
  })
})
