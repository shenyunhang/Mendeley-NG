import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Behaviour cover for the annotation and reading-position channels.
 *
 * annotationMerge has its own unit tests; what was untested is whether the
 * start-up sync asks only about papers that already have local marks, isolates
 * one broken paper, writes the merge back through a fresh read, and only
 * pushes marks that have positions and a filehash. The reading-position cases
 * pin down a real defect: an in-process snapshot of reading.json that never
 * expired could overwrite a page another writer had just saved.
 *
 * The stubs are on the input side: Electron, the cloud client and the JSON
 * cache. The real merge rules run unchanged.
 */
import type { Annotation, CloudAnnotation } from '../shared/types'
import { MAX_READING_PAGE, normalizeReadingPage } from '../shared/readingPage'

const stub = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const state: {
    annotations: Annotation[]
    annotationReads: number
    reading: Record<string, number>
    notes: Record<string, string>
    savedAnnotations: Annotation[][]
    savedReading: Record<string, number>[]
    cloudByDoc: Map<string, CloudAnnotation[]>
    hashByDoc: Map<string, string | null>
    created: Record<string, unknown>[]
    failDocs: Set<string>
    clientFail: string | null
    annotationsReadError: string | null
    annotationsWriteError: string | null
    readingReadError: string | null
    /** Holds the queued merge write so a test can see whether an independent
     *  cloud request was started while the write chain was busy. */
    transformGate: (() => Promise<void>) | null
  } = {
    annotations: [],
    annotationReads: 0,
    reading: {},
    notes: {},
    savedAnnotations: [],
    savedReading: [],
    cloudByDoc: new Map(),
    hashByDoc: new Map(),
    created: [],
    failDocs: new Set(),
    clientFail: null,
    annotationsReadError: null,
    annotationsWriteError: null,
    readingReadError: null,
    transformGate: null
  }
  const client = {
    listAnnotations: async (docId: string) => {
      if (state.failDocs.has(docId)) throw new Error('cloud refused ' + docId)
      return state.cloudByDoc.get(docId) ?? []
    },
    fileHash: async (docId: string) => state.hashByDoc.get(docId) ?? null,
    createAnnotation: async (body: Record<string, unknown>) => {
      state.created.push(body)
      return { id: 'R' + state.created.length, ...body }
    },
    deleteAnnotation: async () => {}
  }
  return { handlers, state, client }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      stub.handlers.set(channel, fn)
    }
  },
  app: { getPath: () => '/tmp/mendeley-ng-marks-test', getVersion: () => '0.0.0' }
}))

vi.mock('../electron/main/library', () => ({
  ensureClient: () => {
    if (stub.state.clientFail) throw new Error(stub.state.clientFail)
    return stub.client
  }
}))

vi.mock('../electron/main/store', () => ({
  loadAnnotations: () => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    return stub.state.annotations.map((a) => ({ ...a }))
  },
  readAnnotationRows: () => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    return stub.state.annotations.map((a) => ({ ...a }))
  },
  // The renderer's read door shares the same cache and trust rules; the stub
  // keeps the same answer so the failure cases still exercise the handler.
  readAnnotationRowsAsync: async () => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    return stub.state.annotations.map((a) => ({ ...a }))
  },
  // The real door answers from the stamp-checked by-document index; the stub
  // filters the same table so the handler's failure cases stay about the
  // input gate and the answer, not about how the index was built.
  readAnnotationRowsByDocAsync: async (docId: string) => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    return stub.state.annotations.filter((a) => a.docId === docId).map((a) => ({ ...a }))
  },
  annotationStartSnapshot: () => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    const docIds = [...new Set(stub.state.annotations.map((a) => a.docId))]
    const pushCandidateIds = docIds.filter((id) =>
      stub.state.annotations.some((a) => a.docId === id && !a.remoteId && !!a.pos?.length)
    )
    return { docIds, pushCandidateIds }
  },
  // The real door is a stamp-checked by-document index built with the same
  // cache; the stub keeps one read per paper so the behavioural counts stay
  // about freshness rather than about how the index finds the rows.
  annotationRowsByDoc: (docId: string) => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    return stub.state.annotations.filter((a) => a.docId === docId).map((a) => ({ ...a }))
  },
  // The real door is O(1) and stamp-checked; the stub keeps the same count so
  // the "one fresh read per upload" assertion stays about behaviour, not cost.
  findAnnotation: (id: string) => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    const hit = stub.state.annotations.find((a) => a.id === id)
    return hit ? { ...hit } : undefined
  },
  // The single chain head: the mutator is handed a fresh copy of the table,
  // and only its answer is written. The stub keeps one read per transform so
  // the "one fresh read before the write" assertion stays about behaviour.
  queueAnnotationsTransform: async (
    mutator: (current: Annotation[]) => Annotation[] | Promise<Annotation[]>
  ) => {
    stub.state.annotationReads++
    if (stub.state.annotationsReadError) throw new Error(stub.state.annotationsReadError)
    if (stub.state.annotationsWriteError) throw new Error(stub.state.annotationsWriteError)
    if (stub.state.transformGate) await stub.state.transformGate()
    const next = await mutator(stub.state.annotations.map((a) => ({ ...a })))
    stub.state.annotations = next.map((a) => ({ ...a }))
    stub.state.savedAnnotations.push(next)
  },
  // The renderer's write is the async queued door; the same failure must
  // reject its promise rather than answer {ok:true} on an unchanged file.
  saveAnnotationsAsync: async (list: Annotation[]) => {
    if (stub.state.annotationsWriteError) throw new Error(stub.state.annotationsWriteError)
    stub.state.annotations = list.map((a) => ({ ...a }))
    stub.state.savedAnnotations.push(list)
  },
  loadReading: () => {
    if (stub.state.readingReadError) throw new Error(stub.state.readingReadError)
    return { ...stub.state.reading }
  },
  saveReading: (r: Record<string, number>) => {
    stub.state.reading = { ...r }
    stub.state.savedReading.push({ ...r })
  },
  // The real door reads the fresh table at the head of the write chain; the
  // stub models that answer so the merge behaviour stays under test.
  setReadingAsync: async (id: string, page: number) => {
    if (stub.state.readingReadError) throw new Error(stub.state.readingReadError)
    const next = { ...stub.state.reading, [id]: normalizeReadingPage(page) }
    stub.state.reading = next
    stub.state.savedReading.push({ ...next })
  },
  loadNotes: () => ({ ...stub.state.notes }),
  loadNotesAsync: async () => ({ ...stub.state.notes }),
  loadReadingAsync: async () => {
    if (stub.state.readingReadError) throw new Error(stub.state.readingReadError)
    return { ...stub.state.reading }
  },
  setNoteAsync: async (id: string, text: string) => {
    const value = text.trim()
    if (value) stub.state.notes[id] = value
    else delete stub.state.notes[id]
  }
}))

function ann(over: Partial<Annotation> = {}): Annotation {
  return {
    id: 'L1',
    docId: 'd1',
    page: 1,
    type: 'highlight',
    color: '#8ed6f5',
    rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
    created: 'now',
    ...over
  }
}

function cloud(over: Partial<CloudAnnotation> = {}): CloudAnnotation {
  return {
    id: 'C1',
    document_id: 'd1',
    type: 'highlight',
    positions: [
      { top_left: { x: 10, y: 20 }, bottom_right: { x: 50, y: 40 }, page: 2 }
    ],
    ...over
  }
}

/** A promise the test resolves by hand, so the write chain can be held. */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => { resolve = res })
  return { promise, resolve }
}

async function invoke(name: string, ...args: unknown[]): Promise<unknown> {
  const h = stub.handlers.get(name)
  if (!h) throw new Error('channel not registered: ' + name)
  return await h(null, ...args)
}

beforeAll(async () => {
  const { registerMarksIpc } = await import('../electron/main/ipc/marks')
  registerMarksIpc()
})

beforeEach(() => {
  stub.state.annotations = []
  stub.state.annotationReads = 0
  stub.state.reading = {}
  stub.state.notes = {}
  stub.state.savedAnnotations = []
  stub.state.savedReading = []
  stub.state.cloudByDoc = new Map()
  stub.state.hashByDoc = new Map()
  stub.state.created = []
  stub.state.failDocs = new Set()
  stub.state.clientFail = null
  stub.state.annotationsReadError = null
  stub.state.annotationsWriteError = null
  stub.state.readingReadError = null
  stub.state.transformGate = null
})

describe('the harness', () => {
  it('captures the channels it is about to exercise', () => {
    for (const name of [
      'annotations:syncAtStart',
      'annotations:load',
      'annotations:save',
      'annotations:edit',
      'reading:load',
      'reading:set',
      'notes:load',
      'notes:set'
    ]) {
      expect(stub.handlers.has(name), name).toBe(true)
    }
  })
})

describe('annotations:syncAtStart', () => {
  it('returns a quiet skip when there is no client', async () => {
    stub.state.clientFail = 'NO_TOKEN'
    const r = (await invoke('annotations:syncAtStart')) as {
      docs: number
      pulled: number
      pushed: number
      skipped: string[]
    }
    expect(r.docs).toBe(0)
    expect(r.pulled).toBe(0)
    expect(r.skipped[0]).toContain('NO_TOKEN')
  })

  it('asks only about papers that already have local marks, once each', async () => {
    stub.state.annotations = [
      ann({ id: 'L1', docId: 'd1' }),
      ann({ id: 'L2', docId: 'd1' }),
      ann({ id: 'L3', docId: 'd2' })
    ]
    const asked: string[] = []
    const original = stub.client.listAnnotations
    stub.client.listAnnotations = async (id: string) => {
      asked.push(id)
      return original(id)
    }
    try {
      const r = (await invoke('annotations:syncAtStart')) as { docs: number }
      expect(r.docs).toBe(2)
      expect(asked).toEqual(['d1', 'd2'])
    } finally {
      stub.client.listAnnotations = original
    }
  })

  it('keeps several papers in flight and reads the table once per paper', async () => {
    stub.state.annotations = [
      ann({ id: 'L1', docId: 'd1' }),
      ann({ id: 'L2', docId: 'd2' }),
      ann({ id: 'L3', docId: 'd3' })
    ]
    let inFlight = 0
    let peak = 0
    const original = stub.client.listAnnotations
    stub.client.listAnnotations = async (id: string) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return original(id)
    }
    try {
      const r = (await invoke('annotations:syncAtStart')) as { docs: number; pulled: number }
      expect(r.docs).toBe(3)
      expect(r.pulled).toBe(0)
      expect(peak).toBeGreaterThan(1)
      // one pass to learn the ids, then one fresh read per paper
      expect(stub.state.annotationReads).toBe(4)
      // nothing came back from the cloud, so no file needs rewriting
      expect(stub.state.savedAnnotations).toEqual([])
    } finally {
      stub.client.listAnnotations = original
    }
  })

  it('an unreadable local table stops claiming instead of asking every paper', async () => {
    stub.state.annotations = Array.from({ length: 12 }, (_, i) =>
      ann({ id: 'L' + i, docId: 'd' + i })
    )
    const asked: string[] = []
    const original = stub.client.listAnnotations
    stub.client.listAnnotations = async (docId: string) => {
      asked.push(docId)
      // The table goes bad while the first papers are in flight. Without a
      // stop all twelve ids would be asked about and each would add one
      // raw exception string to the diagnostic answer.
      if (asked.length === 1) stub.state.annotationsReadError = 'annotations.json 格式不正确'
      return original(docId)
    }
    try {
      const r = (await invoke('annotations:syncAtStart')) as {
        docs: number
        skipped: string[]
        skippedTotal: number
      }
      expect(r.docs).toBe(12)
      expect(asked.length).toBeLessThanOrEqual(3)
      expect(r.skippedTotal).toBeGreaterThanOrEqual(9)
      expect(r.skipped.join(' ')).toContain('annotations table unreadable')
      expect(stub.state.savedAnnotations).toEqual([])
    } finally {
      stub.client.listAnnotations = original
      stub.state.annotationsReadError = null
    }
  })

  it('the filehash GET starts before the annotation list GET', async () => {
    stub.state.annotations = [
      ann({ id: 'L1', pos: [{ page: 3, x: 1, y: 2, w: 3, h: 4 }] })
    ]
    stub.state.hashByDoc.set('d1', 'sha1-hash')
    const order: string[] = []
    const originalHash = stub.client.fileHash
    const originalList = stub.client.listAnnotations
    stub.client.fileHash = async (docId: string) => {
      order.push('hash')
      return originalHash(docId)
    }
    stub.client.listAnnotations = async (docId: string) => {
      order.push('list')
      return originalList(docId)
    }
    try {
      const r = (await invoke('annotations:syncAtStart')) as { pushed: number }
      expect(r.pushed).toBe(1)
      expect(order).toEqual(['hash', 'list'])
    } finally {
      stub.client.fileHash = originalHash
      stub.client.listAnnotations = originalList
    }
  })

  it('merges a new cloud mark into the file and counts it', async () => {
    stub.state.annotations = [ann({ id: 'L1', docId: 'd1' })]
    stub.state.cloudByDoc.set('d1', [cloud({ id: 'C1' })])
    const r = (await invoke('annotations:syncAtStart')) as { pulled: number }
    expect(r.pulled).toBe(1)
    const ids = stub.state.annotations.map((a) => a.id)
    expect(ids).toContain('L1')
    expect(ids).toContain('cloud-C1')
    expect(stub.state.annotations.find((a) => a.id === 'cloud-C1')?.remoteId).toBe('C1')
  })

  it('one broken paper does not stop the others', async () => {
    stub.state.annotations = [ann({ docId: 'd1' }), ann({ id: 'L2', docId: 'd2' })]
    stub.state.failDocs.add('d1')
    stub.state.cloudByDoc.set('d2', [cloud({ id: 'C2', document_id: 'd2' })])
    const r = (await invoke('annotations:syncAtStart')) as {
      docs: number
      pulled: number
      skipped: string[]
    }
    expect(r.docs).toBe(2)
    expect(r.skipped).toHaveLength(1)
    expect(r.skipped[0]).toContain('d1')
    expect(r.pulled).toBe(1)
    expect(stub.state.annotations.map((a) => a.id)).toContain('cloud-C2')
  })

  it('pushes a local mark with positions and records the remote id', async () => {
    stub.state.annotations = [
      ann({ id: 'L1', pos: [{ page: 3, x: 1, y: 2, w: 3, h: 4 }] })
    ]
    stub.state.hashByDoc.set('d1', 'sha1-hash')
    const r = (await invoke('annotations:syncAtStart')) as { pushed: number }
    expect(r.pushed).toBe(1)
    expect(stub.state.created).toHaveLength(1)
    expect(stub.state.created[0]).toMatchObject({
      document_id: 'd1',
      filehash: 'sha1-hash',
      type: 'highlight'
    })
    expect(stub.state.annotations.find((a) => a.id === 'L1')?.remoteId).toBe('R1')
  })

  it('records several uploads with one full-table write, not one per mark', async () => {
    const pos = [{ page: 3, x: 1, y: 2, w: 3, h: 4 }]
    stub.state.annotations = [
      ann({ id: 'L1', pos }),
      ann({ id: 'L2', pos }),
      ann({ id: 'L3', pos })
    ]
    stub.state.hashByDoc.set('d1', 'sha1-hash')
    const r = (await invoke('annotations:syncAtStart')) as { pushed: number }
    expect(r.pushed).toBe(3)
    expect(stub.state.created).toHaveLength(3)
    // ids, the post-pull merge, one fresh read per upload, one before the write
    expect(stub.state.annotationReads).toBe(1 + 1 + 3 + 1)
    expect(stub.state.savedAnnotations).toHaveLength(1)
    expect(stub.state.annotations.map((a) => a.remoteId)).toEqual(['R1', 'R2', 'R3'])
  })

  it('asks for the filehash while the merged rows are still being written', async () => {
    stub.state.annotations = [
      ann({ id: 'L1', pos: [{ page: 3, x: 1, y: 2, w: 3, h: 4 }] })
    ]
    stub.state.cloudByDoc.set('d1', [cloud({ id: 'C1' })])
    stub.state.hashByDoc.set('d1', 'sha1-hash')
    let hashAsked = false
    const originalHash = stub.client.fileHash
    stub.client.fileHash = async (docId: string) => {
      hashAsked = true
      return originalHash(docId)
    }
    const write = deferred()
    stub.state.transformGate = () => write.promise
    try {
      const running = invoke('annotations:syncAtStart')
      // Let the cloud answer, the fresh read and the queued write start.
      for (let i = 0; i < 8; i++) await Promise.resolve()
      // With the old serial shape the hash request only started after the
      // write resolved, so this was false while the chain was held.
      expect(hashAsked).toBe(true)
      write.resolve()
      const r = (await running) as { pulled: number; pushed: number }
      expect(r.pulled).toBe(1)
      expect(r.pushed).toBe(1)
      expect(stub.state.created[0]).toMatchObject({ filehash: 'sha1-hash' })
    } finally {
      stub.client.fileHash = originalHash
      write.resolve()
    }
  })

  it('does not push when the cloud has no filehash for the paper', async () => {
    stub.state.annotations = [
      ann({ id: 'L1', pos: [{ page: 3, x: 1, y: 2, w: 3, h: 4 }] })
    ]
    const r = (await invoke('annotations:syncAtStart')) as { pushed: number }
    expect(r.pushed).toBe(0)
    expect(stub.state.created).toEqual([])
  })
})

it('笔记 IPC 只传一篇文献，不再接受整表覆盖', async () => {
  expect(stub.handlers.has('notes:save')).toBe(false)
  await invoke('notes:set', 'paper-a', '甲')
  await invoke('notes:set', 'paper-b', '乙')
  expect(await invoke('notes:load')).toEqual({ 'paper-a': '甲', 'paper-b': '乙' })
})

describe('损坏文件的写回路径', () => {
  it('annotations:save 写失败时以失败拒绝，不返回静默的 {ok:true}', async () => {
    stub.state.annotations = [ann({ id: 'L1' })]
    stub.state.annotationsWriteError = 'annotations.json 格式不正确'
    await expect(invoke('annotations:save', [])).rejects.toThrow('annotations.json 格式不正确')
    expect(stub.state.annotations.map((a) => a.id)).toEqual(['L1'])
  })

  it('annotations:save 拒绝整表以外的输入', async () => {
    await expect(invoke('annotations:save', null)).rejects.toThrow()
    expect(stub.state.savedAnnotations).toEqual([])
  })

  it('标注表读不动时读取失败、启动同步安静跳过且不写回', async () => {
    stub.state.annotationsReadError = 'annotations.json 格式不正确'
    await expect(invoke('annotations:load')).rejects.toThrow('annotations.json 格式不正确')
    const r = (await invoke('annotations:syncAtStart')) as {
      docs: number
      pulled: number
      pushed: number
      skipped: string[]
    }
    expect(r.docs).toBe(0)
    expect(r.pulled).toBe(0)
    expect(r.pushed).toBe(0)
    expect(r.skipped).toHaveLength(1)
    expect(r.skipped[0]).toContain('annotations.json 格式不正确')
    expect(stub.state.savedAnnotations).toEqual([])
  })

  it('reading:set 读不动时拒绝写入，原阅读位置不变', async () => {
    stub.state.reading = { d1: 12 }
    stub.state.readingReadError = 'reading.json 格式不正确'
    await expect(invoke('reading:set', 'd2', 3)).rejects.toThrow('reading.json 格式不正确')
    expect(stub.state.savedReading).toEqual([])
    expect(stub.state.reading).toEqual({ d1: 12 })
  })
})

describe('reading position', () => {
  it('clamps the page to a positive whole number', async () => {
    await invoke('reading:set', 'd1', 0)
    await invoke('reading:set', 'd2', -4)
    await invoke('reading:set', 'd3', 7.9)
    expect(stub.state.reading).toEqual({ d1: 1, d2: 1, d3: 7 })
  })

  it('a non-finite or astronomical page cannot poison the next write', async () => {
    await invoke('reading:set', 'd1', Infinity)
    await invoke('reading:set', 'd2', 'Infinity')
    await invoke('reading:set', 'd3', Number.MAX_VALUE)
    await invoke('reading:set', 'd4', NaN)
    expect(stub.state.reading).toEqual({ d1: 1, d2: 1, d3: MAX_READING_PAGE, d4: 1 })
  })

  it('reading:load reports what is on disk', async () => {
    stub.state.reading = { d1: 12 }
    expect(await invoke('reading:load')).toEqual({ d1: 12 })
  })

  it('never overwrites a page another writer saved since the last set', async () => {
    await invoke('reading:set', 'd1', 3)
    // Another writer (a second window, a restore, a hand edit) lands between
    // two sets. loadReading() is the only place that can see it.
    stub.state.reading = { d1: 3, d2: 7 }
    await invoke('reading:set', 'd3', 5)
    expect(stub.state.reading).toEqual({ d1: 3, d2: 7, d3: 5 })
    expect(await invoke('reading:load')).toEqual({ d1: 3, d2: 7, d3: 5 })
  })
})

describe('one gesture, one paper: the scoped edit channel', () => {
  const row = (id: string, docId: string, remoteId?: string): Annotation => ({
    id,
    docId,
    page: 2,
    type: 'highlight',
    color: '#ffd54a',
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
    created: '2026-01-01T00:00:00.000Z',
    ...(remoteId ? { remoteId } : {})
  })

  it('adds one mark and answers only that paper\'s rows', async () => {
    stub.state.annotations = [row('a1', 'paper-a'), row('b1', 'paper-b')]
    const added = row('a2', 'paper-a')
    const answer = await invoke('annotations:edit', {
      kind: 'add', docId: 'paper-a', annotation: added
    }) as { rows: Annotation[]; removed: Annotation | null }
    expect(stub.state.annotations.map((a) => a.id)).toEqual(['a1', 'b1', 'a2'])
    expect(answer.rows.map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(answer.removed).toBeNull()
    // The transform reads the fresh table once at the chain head; the
    // renderer never sends or receives another paper's rows.
    expect(stub.state.annotationReads).toBe(1)
  })

  it('hands back the fresh cloud id of the row a removal took out', async () => {
    stub.state.annotations = [row('a1', 'paper-a', 'R-cloud-1'), row('a2', 'paper-a'), row('b1', 'paper-b')]
    const answer = await invoke('annotations:edit', {
      kind: 'remove', docId: 'paper-a', id: 'a1'
    }) as { rows: Annotation[]; removed: Annotation | null }
    expect(answer.removed?.remoteId).toBe('R-cloud-1')
    expect(answer.rows.map((a) => a.id)).toEqual(['a2'])
    expect(stub.state.annotations.map((a) => a.id)).toEqual(['a2', 'b1'])
    expect((await invoke('annotations:load')) as Annotation[]).toHaveLength(2)
  })

  it('a second gesture sees the answer of the first', async () => {
    stub.state.annotations = [row('a1', 'paper-a')]
    const first = await invoke('annotations:edit', {
      kind: 'color', docId: 'paper-a', id: 'a1', color: '#62d3c4'
    }) as { rows: Annotation[] }
    expect(first.rows[0]?.color).toBe('#62d3c4')
    const second = await invoke('annotations:edit', {
      kind: 'note', docId: 'paper-a', id: 'a1', text: 'a note'
    }) as { rows: Annotation[] }
    expect(second.rows[0]?.note).toBe('a note')
    expect(second.rows[0]?.color).toBe('#62d3c4')
  })

  it('refuses a malformed intent without touching the table', async () => {
    stub.state.annotations = [row('a1', 'paper-a')]
    const before = JSON.stringify(stub.state.annotations)
    await expect(invoke('annotations:edit', {
      kind: 'add', docId: 'paper-a', annotation: { ...row('a2', 'paper-a'), docId: 'paper-b' }
    })).rejects.toThrow('标注修改格式不正确或超出上限')
    await expect(invoke('annotations:edit', { kind: 'remove', docId: 'paper-a' }))
      .rejects.toThrow('标注修改格式不正确或超出上限')
    expect(JSON.stringify(stub.state.annotations)).toBe(before)
    expect(stub.state.savedAnnotations).toEqual([])
  })
})

describe('annotations:rowsFor and annotations:sync', () => {
  const points = (page: number) => [{ page, x: 1, y: 2, w: 3, h: 4 }]
  const cloud = (id: string): CloudAnnotation => ({
    id,
    document_id: 'paper-a',
    type: 'highlight',
    text: 'cloud words',
    positions: [{ top_left: { x: 1, y: 2 }, bottom_right: { x: 4, y: 6 }, page: 1 }]
  })
  const intent = (over: Record<string, unknown> = {}) => ({
    docId: 'paper-a', cloud: [cloud('R-cloud-1')], uploaded: [], ...over
  })
  const local = (id: string, docId: string, remoteId?: string): Annotation => ({
    id,
    docId,
    page: 1,
    type: 'highlight',
    color: '#ffd54a',
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
    created: '2026-01-01T00:00:00.000Z',
    pos: points(1),
    ...(remoteId ? { remoteId } : {})
  })

  it('reads only this paper\'s rows from the cached table', async () => {
    stub.state.annotations = [local('a1', 'paper-a'), local('b1', 'paper-b')]
    const answer = (await invoke('annotations:rowsFor', 'paper-a')) as Annotation[]
    expect(answer.map((a) => a.id)).toEqual(['a1'])
    await expect(invoke('annotations:rowsFor', 'x'.repeat(5000))).rejects.toThrow()
    await expect(invoke('annotations:rowsFor', 42)).rejects.toThrow()
  })

  it('merges the cloud and the upload receipts without touching another paper', async () => {
    stub.state.annotations = [
      local('a1', 'paper-a', 'R-cloud-1'),
      local('a2', 'paper-a'),
      local('b1', 'paper-b')
    ]
    const answer = (await invoke('annotations:sync', intent({
      cloud: [cloud('R-cloud-1'), cloud('R-new')],
      uploaded: [{ id: 'a2', remoteId: 'R-cloud-2', pos: points(7) }]
    }))) as { rows: Annotation[] }
    expect(answer.rows.map((a) => a.id).sort()).toEqual(['a1', 'a2', 'cloud-R-new'])
    expect(answer.rows.find((a) => a.id === 'a2')?.remoteId).toBe('R-cloud-2')
    expect(stub.state.annotations.filter((a) => a.docId === 'paper-b').map((a) => a.id))
      .toEqual(['b1'])
    expect(stub.state.annotations.find((a) => a.id === 'cloud-R-new')?.remoteId).toBe('R-new')
  })

  it('drops a cloud-owned row the cloud no longer lists', async () => {
    stub.state.annotations = [local('a1', 'paper-a', 'R-gone'), local('a2', 'paper-a')]
    const answer = (await invoke('annotations:sync', intent({ cloud: [] }))) as { rows: Annotation[] }
    expect(answer.rows.map((a) => a.id)).toEqual(['a2'])
    expect(stub.state.annotations.map((a) => a.id)).toEqual(['a2'])
  })

  it('the merge sees rows that landed while the network was answering', async () => {
    stub.state.annotations = [local('a1', 'paper-a')]
    stub.state.transformGate = async () => {
      stub.state.annotations = [local('a1', 'paper-a'), local('late', 'paper-a')]
    }
    const answer = (await invoke('annotations:sync', intent({ cloud: [cloud('R-cloud-1')] }))) as { rows: Annotation[] }
    expect(answer.rows.map((a) => a.id).sort()).toEqual(['a1', 'cloud-R-cloud-1', 'late'])
  })

  it('refuses a malformed intent without touching the table', async () => {
    stub.state.annotations = [local('a1', 'paper-a')]
    const before = JSON.stringify(stub.state.annotations)
    await expect(invoke('annotations:sync', intent({
      cloud: [{ ...cloud('R'), positions: [{ top_left: { x: NaN, y: 1 }, bottom_right: { x: 2, y: 2 }, page: 1 }] }]
    }))).rejects.toThrow('标注同步数据格式不正确或超出上限')
    await expect(invoke('annotations:sync', null)).rejects.toThrow('标注同步数据格式不正确或超出上限')
    expect(JSON.stringify(stub.state.annotations)).toBe(before)
    expect(stub.state.savedAnnotations).toEqual([])
  })
})
