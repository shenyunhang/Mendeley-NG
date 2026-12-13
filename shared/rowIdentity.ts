/**
 * Did an array edit change any row, or just the array holding them?
 *
 * Both the queued library edits and the three-way sync reconcile build a new
 * array on every run: `lib.docs = lib.docs.filter(...)`,
 * `reconcileSyncWrite` ends with `[...kept, ...localAdditions]`. The rows
 * inside are shared with the read cache whenever nothing changed, because
 * every writer replaces a row instead of editing it in place. Comparing only
 * the array identity therefore calls a no-op a write, and a "write" here is
 * twelve megabytes of `JSON.stringify`, a temp file, a rename and one full
 * structured-clone answer across the IPC boundary.
 *
 * This is a deliberately conservative rule. Length and position are compared
 * first, then identity row by row; a different object at the same position is
 * answered as changed even when its fields happen to be equal. That costs one
 * extra whole-file write in a rare case and never skips a real edit, which is
 * the direction a write gate has to err in.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

export function rowsIdentityChanged(
  before: readonly unknown[],
  after: readonly unknown[]
): boolean {
  if (before === after) return false
  if (before.length !== after.length) return true
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) return true
  }
  return false
}
