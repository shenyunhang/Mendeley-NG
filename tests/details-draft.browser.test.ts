import React, * as hooks from 'react'
import type { Doc } from '../shared/types'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DetailsPanel from '../src/components/DetailsPanel'
import { detailsChanges, parseDetailsYear, reconcileDetailsDraft } from '../src/lib/detailsDraft'
import { detailsFormBaseline, detailsFormDirty } from '../src/lib/detailsForm'
import { DocumentNotes } from '../src/lib/documentNotes'
import { makeTranslator } from '../src/lib/i18n'
import { I18nProvider } from '../src/lib/i18nContext'

vi.mock('react', async (load) => ({ ...await load<typeof import('react')>() }))

const doc = {
  id: 'sample', title: 'Sample paper', authors: [{ last_name: 'Lin', first_name: 'A' }],
  year: 2022, source: 'Sample journal', abstract: 'Summary', type: 'journal',
  identifiers: { doi: '10.1234/sample' }, city: 'Paris', tags: ['read']
}
const baseline = detailsFormBaseline(doc)
const original = { ...baseline, type: doc.type }

describe('详情草稿按字段合并', () => {
  it('每个表单字段都只提交实际差异，改回原值即撤销；即时写入类型不混入', () => {
    const changedType = { ...original, type: 'book' }
    expect(detailsChanges(changedType, baseline)).toEqual({})
    expect(detailsChanges(changedType, original)).toEqual({})
    for (const key of Object.keys(baseline) as (keyof typeof baseline)[]) {
      const value = baseline[key] ? '' : 'new'
      const draft = { ...original, [key]: value }
      expect(detailsChanges(draft, baseline)).toEqual({ [key]: value })
      expect(detailsFormDirty(draft, baseline, false)).toBe(true)
      expect(detailsChanges({ ...draft, [key]: baseline[key] }, baseline)).toEqual({})
    }
  })

  it('同篇更新时保留本地改动和清空，同时接收未编辑的补全字段', () => {
    const draft = { ...original, title: 'Draft', abstract: '' }
    const next = { ...original, title: 'Cloud', doi: '10.1234/new', type: 'book', year: '2025' }
    const merged = reconcileDetailsDraft(original, draft, next)
    expect(merged).toEqual({ ...next, title: 'Draft', abstract: '' })
    expect(detailsChanges(merged, next)).toEqual({ title: 'Draft', abstract: '' })
  })

  it('保存中改回旧值仍然是新输入，未继续编辑的字段显示归一化回包', () => {
    const sent = { ...original, title: 'Sent', year: '02021' }
    const current = { ...sent, title: original.title, pages: '1–3' }
    const answer = { ...sent, year: '2021' }
    expect(reconcileDetailsDraft(sent, current, answer)).toEqual({ ...current, year: '2021' })
  })
})

describe('详情年份', () => {
  it.each(['2024X', '2024.0', '20 24', '2e3', '0x10', '10000', '-10000', '-', 'NaN'])('拒绝 %s', (text) => {
    expect(parseDetailsYear(text)).toBeUndefined()
  })

  it('沿用书目整数范围，空白和零含义不同', () => {
    expect(['', '  ', '0', '-9999', '9999', ' 02024 '].map(parseDetailsYear))
      .toEqual([null, null, 0, -9999, 9999, 2024])
  })
})

// Node 中只渲染组件，不启动窗口或连接 IPC。
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// 服务端渲染不保留跨次渲染的状态，也不执行 effect。只补这两项，
// 从面板返回的元素读取值、调用真实的输入和保存处理器。
function mountPanel() {
  vi.stubGlobal('React', React)
  const patchDoc = vi.fn<(id: string, body: Record<string, unknown>) => Promise<Doc>>()
  vi.stubGlobal('window', { api: { patchDoc } })
  const slots: unknown[] = []
  const effects: React.EffectCallback[] = []
  let index = 0
  vi.spyOn(hooks, 'useState').mockImplementation(((initial: unknown) => {
    const i = index++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [slots[i], (value: unknown) => {
      slots[i] = typeof value === 'function' ? value(slots[i]) : value
    }]
  }) as typeof hooks.useState)
  vi.spyOn(hooks, 'useRef').mockImplementation(((initial: unknown) =>
    slots[index++] ??= { current: initial }) as typeof hooks.useRef)
  vi.spyOn(hooks, 'useEffect').mockImplementation((run, deps) => {
    const i = index++
    const previous = slots[i] as React.DependencyList | undefined
    if (!previous || !deps || deps.some((d, j) => d !== previous[j])) effects.push(run)
    slots[i] = deps
  })

  const notes = new DocumentNotes({ loadNotes: vi.fn(), setNote: vi.fn() }, vi.fn())
  const onSaved = vi.fn()
  let current: Doc = doc
  const controls = new Map<string, React.ReactElement>()
  function collect(nodes: React.ReactNode) {
    React.Children.forEach(nodes, (node) => {
      if (!React.isValidElement<React.HTMLProps<HTMLElement>>(node)) return
      const props = node.props
      const key = props['aria-label'] ?? props.role ?? props.className
      if (key) controls.set(key, node)
      collect(props.children)
    })
  }
  type Panel = React.FC<React.ComponentProps<typeof DetailsPanel>>
  const Panel = (DetailsPanel as React.MemoExoticComponent<Panel>).type
  function Probe() {
    collect(Panel({ doc: current, notes, onSaved, folders: [], onLoadNotes: vi.fn(), onToggleFolder: vi.fn() }))
    return null
  }
  function draw() {
    index = 0
    controls.clear()
    renderToStaticMarkup(React.createElement(I18nProvider, {
      translator: makeTranslator('zh'), children: React.createElement(Probe)
    }))
  }
  function refresh(next = current) {
    current = next
    draw()
    if (effects.length) {
      for (const run of effects.splice(0)) run()
      draw()
    }
  }
  refresh()
  const control = (label: string) => controls.get(label)!.props
  return {
    control, patchDoc, onSaved, refresh,
    edit(label: string, value: string) {
      control(label).onChange({ target: { value } })
      refresh()
    },
    save(): Promise<void> { return control('primary').onClick() }
  }
}

function deferredPatch() {
  let resolve!: (doc: Doc) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Doc>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('详情面板保存行为', () => {
  it('提交后撤回到原值，并发刷新先到达，回包后仍能再次保存撤回', async () => {
    const p = mountPanel()
    const request = deferredPatch()
    p.patchDoc.mockReturnValueOnce(request.promise)
    p.edit('标题', 'B')
    const saving = p.save()
    p.edit('标题', doc.title)
    const answer = { ...doc, title: 'B', source: 'Cloud' }
    p.refresh(answer)
    expect(p.control('标题').value).toBe(doc.title)
    expect(p.control('发表处').value).toBe('Cloud')
    request.resolve(answer)
    await saving
    p.refresh({ ...answer })
    expect(p.control('标题').value).toBe(doc.title)
    expect(p.control('primary').disabled).toBe(false)
    p.patchDoc.mockResolvedValueOnce(doc)
    await p.save()
    expect(p.patchDoc).toHaveBeenLastCalledWith(doc.id, { title: doc.title })
  })

  it('多次刷新保护已提交值、清空和提交后输入，成功接收未再编辑的归一化值', async () => {
    const p = mountPanel()
    const request = deferredPatch()
    p.patchDoc.mockReturnValueOnce(request.promise)
    p.edit('年份', '02024')
    p.edit('摘要', '')
    const saving = p.save()
    p.edit('发表处', 'New')
    p.refresh({ ...doc, source: 'New', abstract: '' })
    const answer = { ...doc, year: 2024, title: 'Cloud' }
    p.refresh(answer)
    expect(p.control('年份').value).toBe('02024')
    expect(p.control('摘要').value).toBe('')
    expect(p.control('发表处').value).toBe('New')
    expect(p.control('标题').value).toBe('Cloud')
    request.resolve(answer)
    await saving
    p.refresh()
    expect(p.control('年份').value).toBe('2024')
    expect(p.control('摘要').value).toBe(doc.abstract)
    expect(p.control('发表处').value).toBe('New')
  })

  it('失败保留草稿，对最新基线重试', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const p = mountPanel()
    const request = deferredPatch()
    p.patchDoc.mockReturnValueOnce(request.promise)
    p.edit('标题', 'B')
    p.edit('摘要', '')
    const saving = p.save()
    p.edit('标题', doc.title)
    p.refresh({ ...doc, title: 'B' })
    request.reject(new Error('offline'))
    await saving
    p.refresh({ ...doc, title: 'B', source: 'Cloud' })
    expect(p.control('alert').children).toBeTruthy()
    expect(p.control('primary').disabled).toBe(false)
    p.patchDoc.mockResolvedValueOnce(doc)
    await p.save()
    expect(p.patchDoc).toHaveBeenLastCalledWith(doc.id, { title: doc.title, abstract: '' })
  })

  it('切换再返回时，旧请求不能污染新草稿或释放新请求的保护', async () => {
    const p = mountPanel()
    const first = deferredPatch()
    const second = deferredPatch()
    p.patchDoc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    p.edit('标题', 'Old')
    const oldSave = p.save()
    p.refresh({ ...doc, id: 'other', title: 'Other' })
    expect(p.control('标题').value).toBe('Other')
    p.refresh(doc)
    p.edit('标题', 'New')
    const newSave = p.save()
    p.edit('标题', doc.title)
    first.resolve({ ...doc, title: 'Old' })
    await oldSave
    p.refresh({ ...doc, title: 'New' })
    expect(p.onSaved).not.toHaveBeenCalled()
    expect(p.control('primary')['aria-busy']).toBe(true)
    expect(p.control('标题').value).toBe(doc.title)
    second.resolve({ ...doc, title: 'New' })
    await newSave
    expect(p.onSaved).toHaveBeenCalledTimes(1)
  })

  it('非法年份阻止整个提交并保留输入；修正和清空分别发送数字和 null', async () => {
    const p = mountPanel()
    p.edit('标题', 'B')
    p.edit('年份', '2024X')
    await p.save()
    p.refresh({ ...doc })
    expect(p.patchDoc).not.toHaveBeenCalled()
    expect(p.control('年份').value).toBe('2024X')
    expect(p.control('年份')['aria-invalid']).toBe(true)
    expect(p.control('alert').children).toContain('年份')
    const answer = { ...doc, title: 'B', year: 2024 }
    p.patchDoc.mockResolvedValueOnce(answer).mockResolvedValueOnce({ ...answer, year: null })
    p.edit('年份', '2024')
    expect(p.control('年份')['aria-invalid']).toBeUndefined()
    await p.save()
    expect(p.patchDoc).toHaveBeenCalledWith(doc.id, { title: 'B', year: 2024 })
    p.refresh(answer)
    p.edit('年份', '')
    await p.save()
    expect(p.patchDoc).toHaveBeenLastCalledWith(doc.id, { year: null })
  })
})

async function render(language: 'zh' | 'en') {
  vi.stubGlobal('React', React)
  const notes = new DocumentNotes({
    loadNotes: async () => ({ sample: 'Local note' }),
    setNote: async () => ({ ok: true })
  }, vi.fn())
  await notes.load()
  const panel = React.createElement(DetailsPanel, {
    doc, notes, folders: [], onLoadNotes: vi.fn(), onSaved: vi.fn(), onToggleFolder: vi.fn()
  })
  return renderToStaticMarkup(React.createElement(I18nProvider, {
    translator: makeTranslator(language), children: panel
  }))
}

describe('详情面板实际渲染', () => {
  it('标题、作者和摘要优先，演示读取的四个输入值和本地笔记仍可用', async () => {
    const html = await render('zh')
    const controls = [...html.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map(([node]) => node)
    expect(controls.slice(0, 3).map((node) => node.match(/aria-label="([^"]+)"/)?.[1]))
      .toEqual(['标题', '作者（姓, 名，分号分隔）', '摘要'])
    const inputs = controls.filter((node) => node.startsWith('<input')).slice(0, 4)
    expect(inputs.map((node) => node.match(/value="([^"]*)"/)?.[1]))
      .toEqual(['Sample paper', 'Lin, A', '2022', 'Sample journal'])
    expect(html).toMatch(/class="abs-box"[^>]*>Summary<\/textarea>/)
    expect(html).toMatch(/class="note-box"[^>]*>Local note<\/textarea>/)
    expect(html).toContain('aria-keyshortcuts="Enter"')
  })

  it.each(['zh', 'en'] as const)('分组按钮与隐藏内容一一对应，全部字段和操作条在组外（%s）', async (language) => {
    const html = await render(language)
    const groups = [...html.matchAll(/<section class="detail-group">([\s\S]*?)<\/section>/g)]
    expect(groups).toHaveLength(4)
    const ids = new Set<string>()
    for (const [, content] of groups) {
      const button = content.match(/<button type="button"[^>]*aria-expanded="false" aria-controls="([^"]+)"/)
      expect(button).not.toBeNull()
      const id = button![1]
      ids.add(id)
      expect(content).toContain(`<div id="${id}" hidden=""`)
    }
    expect(ids.size).toBe(groups.length)
    expect(groups[0][1]).toContain('Semantic Scholar')
    expect(groups[1][1]).toContain('value="journal"')
    expect(groups[2][1]).toContain('value="10.1234/sample"')
    expect(groups[3][1]).toContain(language === 'zh' ? '文献编号与本地文件' : 'Paper ID and local file')
    const tail = html.slice(html.lastIndexOf('</section>'))
    expect(tail).toMatch(/class="all-fields"[\s\S]*class="all-fields-input"[^>]*value="Paris"[\s\S]*class="meta-actions"/)
  })
})
