import type { DetailsFormBaseline } from './detailsForm'

// 只遍历手动保存的字段。类型、标签和星标各有即时写入路径。
export function detailsChanges(form: DetailsFormBaseline, baseline: DetailsFormBaseline) {
  const changes: Partial<DetailsFormBaseline> = {}
  for (const key of Object.keys(baseline) as (keyof DetailsDraft)[]) {
    if (key !== 'type' && form[key] !== baseline[key]) changes[key] = form[key]
  }
  return changes
}

type DetailsDraft = DetailsFormBaseline & { type: string }

export interface PendingDetailsSave {
  submitted: Partial<DetailsFormBaseline>
  edits: Partial<DetailsFormBaseline>
}

// 同篇刷新时，提交后改回旧值也是输入，不能用与旧基线的差异推断。
export function reconcileDetailsDraft(
  previous: DetailsDraft,
  current: DetailsDraft,
  incoming: DetailsDraft,
  pending?: PendingDetailsSave | null
): DetailsDraft {
  if (pending) return { ...incoming, ...pending.submitted, ...pending.edits }
  return { ...incoming, ...detailsChanges(current, previous) }
}

// 与书目标题和引用键的整数范围一致。null 表示清空，undefined 表示输入无效。
export function parseDetailsYear(input: string): number | null | undefined {
  const text = input.trim()
  if (!text) return null
  if (!/^-?\d+$/.test(text)) return undefined
  const year = Number(text)
  return Math.abs(year) <= 9999 ? year : undefined
}
