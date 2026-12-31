import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { afterLocalWrite, boundedCloudFollowUp } from '../src/lib/cloudFollowUp'
import { IpcTimeoutError, type TimeoutClock } from '../src/lib/ipcTimeout'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = rootUp()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** A clock whose timer can be fired by the test without waiting. */
function fakeClock() {
  const pending: (() => void)[] = []
  const clock: TimeoutClock = {
    set: (fn) => {
      pending.push(fn)
      return pending.length
    },
    clear: (h) => {
      pending[h as number - 1] = () => {}
    }
  }
  return { clock, fire: () => pending.forEach((fn) => fn()) }
}

describe('a bounded cloud follow-up', () => {
  it('reports a lost channel without waiting for it', async () => {
    const { clock, fire } = fakeClock()
    const onFailure = vi.fn()
    const answer = afterLocalWrite(
      Promise.resolve('local'),
      () => new Promise<void>(() => {}),
      { timeoutMs: 60000, onFailure, clock }
    )
    await Promise.resolve()
    fire()
    await expect(answer).resolves.toBe('local')
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect(onFailure.mock.calls[0]?.[0]).toBeInstanceOf(IpcTimeoutError)
  })

  it('writes locally before it talks to the cloud', async () => {
    const seen: string[] = []
    const { clock } = fakeClock()
    await afterLocalWrite(
      Promise.resolve().then(() => { seen.push('local') }),
      () => { seen.push('cloud'); return Promise.resolve() },
      { timeoutMs: 60000, onFailure: vi.fn(), clock }
    )
    expect(seen).toEqual(['local', 'cloud'])
  })

  it('a failed local write propagates and never starts the follow-up', async () => {
    const followUp = vi.fn(() => Promise.resolve())
    const onFailure = vi.fn()
    await expect(afterLocalWrite(
      Promise.reject(new Error('disk full')),
      followUp,
      { timeoutMs: 60000, onFailure }
    )).rejects.toThrow('disk full')
    expect(followUp).not.toHaveBeenCalled()
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('a failed cloud call is only a warning', async () => {
    const onFailure = vi.fn()
    await expect(boundedCloudFollowUp(
      () => Promise.reject(new Error('404')),
      { timeoutMs: 60000, onFailure }
    )).resolves.toBeUndefined()
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ message: '404' }))
  })

  it('no remote copy means no call and no warning', async () => {
    const onFailure = vi.fn()
    await expect(afterLocalWrite(Promise.resolve(7), null, { timeoutMs: 1, onFailure }))
      .resolves.toBe(7)
    expect(onFailure).not.toHaveBeenCalled()
  })
})

describe('the three call sites', () => {
  it('the reader drops the local highlight first and bounds the cloud delete', () => {
    const src = read('src/lib/hooks/usePdfAnnotations.ts')
    // The queue resolves null on failure. Mere settlement is not a receipt.
    expect(src).toContain('const remoteId = answer?.removed?.remoteId')
    expect(src).toContain('await boundedCloudFollowUp(')
    expect(src).toContain('timeoutMs: IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(src).toContain('onFailure: (e) => reportFailure(FAILURE.cloudHighlightRemoval, e)')
    expect(src).not.toContain('/* the cloud copy may already be gone')
    expect(src).not.toContain('deleteRemoteAnnotation(gone.remoteId).catch(')
    // Check the actual scoped write, not the retired whole-table enqueueWrite
    // expression: indexOf returning -1 used to pass both ordering checks.
    const remove = src.slice(src.indexOf('const remove = async'), src.indexOf('const recolor = async'))
    const local = remove.indexOf("const answer = await enqueueEdit({ kind: 'remove'")
    const clear = remove.indexOf('if (alive.current && docIdRef.current === o.docId) setSel(null)')
    expect(clear).toBeGreaterThan(-1)
    expect(local).toBeGreaterThan(clear)
    expect(remove.indexOf('await removeCloudCopy(answer)')).toBeGreaterThan(local)
    expect(src.match(/await removeCloudCopy\(answer\)/g)).toHaveLength(2)
    expect(src.match(/window\.api\.deleteRemoteAnnotation\(remoteId\)/g)).toHaveLength(1)
  })

  it('the notes view and the undo of a merge use the same ceiling', () => {
    const app = readAppSource(read)
    expect(app).toContain('boundedCloudFollowUp(')
    expect(app).toContain("import { boundedCloudFollowUp } from '../cloudFollowUp'")
    expect(app).not.toContain('deleteRemoteAnnotation(gone.remoteId).catch(')
    expect(app).toContain(
      'await raceWithTimeout(window.api.patchDoc(id, { [k]: v }), IPC_CLOUD_ACTION_TIMEOUT_MS)'
    )
    expect(read('tsconfig.node.json')).toContain('"src/lib/cloudFollowUp.ts"')
  })
})
