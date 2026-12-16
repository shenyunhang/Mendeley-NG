import type { FtStatus } from '../../shared/types'

/**
 * Whether two full-text statuses would draw the same window.
 *
 * `ft:progress` is not one channel with one owner. The build loop publishes
 * a status every 300 ms, `indexAddedMany` publishes one after an import, and
 * three command invokes plus two startup polls call `setFtStat` with their
 * own `ftStatus()` answer. Every one of those is a new object with a fresh
 * `skipped` array, so React's identity check says "changed" even when every
 * word on the status bar is the same. An idle library that is polled on a
 * view change repainted the whole window for nothing.
 *
 * The comparison is by the fields the interface reads, including the skipped
 * sample by value and the optional fields that a status from an older build
 * omits. It is deliberately not `JSON.stringify`: that would allocate the
 * whole shape on every beat and would call a `{}` and `undefined` different
 * when the reader sees the same empty list.
 */

type MaybeStatus = FtStatus | null | undefined

/** An absent optional value and its empty/zero form look the same on screen;
 *  a status written before `skippedTotal` travelled with the sample must not
 *  repaint the window on every later comparison. */
const or = <T>(value: T | null | undefined, fallback: T): T =>
  value === null || value === undefined ? fallback : value

function sameSkipped(a: MaybeStatus, b: MaybeStatus): boolean {
  const left = a?.skipped ?? []
  const right = b?.skipped ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i].name !== right[i].name || left[i].why !== right[i].why) return false
  }
  return true
}

/** Number fields are shown as counts; a non-finite one is not a count and is
 *  treated as absent so it cannot compare equal to a real zero. */
function sameNumber(a: number | null | undefined, b: number | null | undefined): boolean {
  const left = or(a, 0)
  const right = or(b, 0)
  return Number.isFinite(left) && Number.isFinite(right) && left === right
}

export function sameFtStatus(a: MaybeStatus, b: MaybeStatus): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    sameNumber(a.indexed, b.indexed) &&
    sameNumber(a.total, b.total) &&
    sameNumber(a.done, b.done) &&
    sameNumber(a.pages, b.pages) &&
    sameNumber(a.bytes, b.bytes) &&
    sameNumber(a.skippedTotal, b.skippedTotal) &&
    sameNumber(a.voidedPages, b.voidedPages) &&
    a.building === b.building &&
    or(a.current, '') === or(b.current, '') &&
    or(a.reader, null) === or(b.reader, null) &&
    or(a.legacy, false) === or(b.legacy, false) &&
    or(a.voided, null) === or(b.voided, null) &&
    sameSkipped(a, b)
  )
}
