/**
 * Is one key's write worth rewriting the whole table?
 *
 * `notes.json` holds years of long text and `reading.json` holds a page for
 * every paper ever opened. Both are written through the per-file chain at the
 * head of a fresh read, so two papers can queue their save without losing
 * each other. But a blur on an unchanged note, a repeated focus event, or a
 * debounced page flush that lands on the page already recorded still ran
 * `JSON.stringify`, a temp file and a rename — and held the chain while the
 * next real write waited.
 *
 * `undefined` means "this key should be absent". A missing key with a real
 * value, a changed value and an existing key being deleted all count as a
 * write; the same value and a deletion that has nothing to delete do not.
 * Values are compared with `Object.is` because these two tables hold only
 * strings and numbers.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

export function tableEntryChanged<V>(
  table: Readonly<Record<string, V>>,
  key: string,
  value: V | undefined
): boolean {
  const has = Object.prototype.hasOwnProperty.call(table, key)
  if (value === undefined) return has
  return !has || !Object.is(table[key], value)
}
