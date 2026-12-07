import { describe, expect, it } from 'vitest'

import { createConfirmQueue, type ConfirmRequest } from '../src/lib/confirmQueue'

function collect() {
  const shown: (string | null)[] = []
  const q = createConfirmQueue<ConfirmRequest>((current) =>
    shown.push(current ? current.req.title : null)
  )
  return { q, shown }
}

describe('one confirmation box serves several destructive actions', () => {
  it('shows the first request immediately and settles it', async () => {
    const { q, shown } = collect()
    const first = q.ask({ title: 'delete' })
    expect(shown).toEqual(['delete'])
    expect(q.current()?.req.title).toBe('delete')
    q.settle(true)
    await expect(first).resolves.toBe(true)
    expect(shown).toEqual(['delete', null])
    expect(q.current()).toBe(null)
    expect(q.size()).toBe(0)
  })

  it('queues a second request instead of dropping the first promise', async () => {
    const { q, shown } = collect()
    const first = q.ask({ title: 'delete' })
    const second = q.ask({ title: 'merge' })
    const third = q.ask({ title: 'purge' })
    expect(shown).toEqual(['delete'])
    expect(q.size()).toBe(2)

    q.settle(false)
    await expect(first).resolves.toBe(false)
    expect(q.current()?.req.title).toBe('merge')
    expect(shown).toEqual(['delete', 'merge'])

    q.settle(true)
    await expect(second).resolves.toBe(true)
    expect(q.current()?.req.title).toBe('purge')

    q.settle(false)
    await expect(third).resolves.toBe(false)
    expect(shown).toEqual(['delete', 'merge', 'purge', null])
  })

  it('clear refuses everything still outstanding', async () => {
    const { q, shown } = collect()
    const a = q.ask({ title: 'a' })
    const b = q.ask({ title: 'b' })
    q.clear()
    await expect(a).resolves.toBe(false)
    await expect(b).resolves.toBe(false)
    expect(shown).toEqual(['a', null])
    expect(q.current()).toBe(null)
    expect(q.size()).toBe(0)
  })

  it('a settle with nothing showing is harmless and does not consume a queued ask', async () => {
    const { q } = collect()
    q.settle(true)
    const a = q.ask({ title: 'a' })
    q.settle(true)
    await expect(a).resolves.toBe(true)
  })
})
