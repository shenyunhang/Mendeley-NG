import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { resolveSelected, toggleRowSelection } from '../src/lib/selectedDoc'

const a = { id: 'a' }
const b = { id: 'b' }
const c = { id: 'c' }
const docs = new Map([a, b, c].map((row) => [row.id, row]))

describe('Ctrl / Cmd 切换行选择', () => {
  it.each([[a, b], [b, a]])('取消 $0.id 后，预览和单篇操作都指向剩余行', (clicked, remaining) => {
    const pair = toggleRowSelection([a.id], b, docs)
    expect(pair.ids).toEqual(['a', 'b'])
    expect(pair.active).toBe(b)
    const next = toggleRowSelection(pair.ids, clicked, docs)
    expect(next.ids).toEqual([remaining.id])
    expect(next.active).toBe(remaining)
    expect(resolveSelected(next.active!.id, docs, null)).toBe(remaining)
    expect(pair.ids).toEqual(['a', 'b'])
  })

  it('从整个库取剩余行的最新记录，不要求仍在筛选结果中', () => {
    const updated = { id: 'a', title: '新标题' }
    const latest = new Map(docs).set('a', updated)
    expect(toggleRowSelection(['a', 'b'], b, latest).active).toBe(updated)
    latest.delete('a')
    expect(toggleRowSelection(['a', 'b'], b, latest).active).toBeUndefined()
  })

  it('首次加入、取消最后一条和取消后仍是多选时保留点击预览和原有顺序', () => {
    expect(toggleRowSelection([], a, docs)).toEqual({ ids: ['a'], active: a })
    expect(toggleRowSelection(['a'], a, docs)).toEqual({ ids: [], active: a })
    expect(toggleRowSelection(['c', 'b', 'a'], b, docs)).toEqual({ ids: ['c', 'a'], active: b })
  })
})

describe('列表选择与单篇操作的接线', () => {
  const app = readFileSync('src/lib/hooks/useRowNavigation.ts', 'utf8').replace(/\r\n/g, '\n')

  it('Shift 优先，锚点保留点击位置，打开切换规则给出的文献', () => {
    const handler = app.split('const onRowSelect = useCallback((')[1]!.split('}, [openPaper])')[0]!
    expect(handler).toContain(`if (mod.shift && anchor != null && anchor >= 0 && anchor < rows.length) {
      const a = Math.min(anchor, index)
      const b = Math.max(anchor, index)
      setMulti(rows.slice(a, b + 1).map((x) => x.id))
    } else if (mod.add) {
      const next = toggleRowSelection(multiRef.current, d, docsByIdRef.current)
      multiRef.current = next.ids
      setMulti(next.ids)
      active = next.active
    } else {
      setMulti([d.id])
    }`)
    expect(handler).toContain(`lastIdx.current = index
    if (active) openPaper(active, null)
    else setSelId(null)`)
    expect(handler).not.toContain('openPaper(d, null)')
  })

  it('导出和复制取同一活动文献，只有导出在无选择时回退到当前视图', () => {
    expect(app).toContain(`const target = useMemo(() => {
    if (multi.length > 1) return selectedDocs
    if (selected) return [selected]
    return filtered`)
    expect(app).toContain(`const citationTarget = useMemo(() => {
    if (multi.length > 1) return selectedDocs
    return selected ? [selected] : []`)
  })
})
