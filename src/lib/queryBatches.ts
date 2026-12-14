/**
 * One bounded batch out of a pasted list of identifiers.
 *
 * A migration-sized paste is a normal way to arrive here, not a mistake:
 * somebody is bringing a reading list from somewhere else. Refusing it with
 * "please paste in batches" made the reader split the list by hand and then
 * guess how to keep the results of each batch. The cap still has to exist —
 * the catalogues rate-limit bursts and the result pane has a window — so the
 * split is done here, once, and both halves stay in the interface: one goes
 * to the lookup loop, the other goes back into the box.
 *
 * No React, no IPC and no clock, so the shape can be checked on its own.
 */

export interface QueryBatch {
  batch: string[]
  rest: string[]
}

export function splitQueryBatch(queries: string[], max: number): QueryBatch {
  if (!Number.isFinite(max) || max < 1) return { batch: [], rest: queries.slice() }
  return { batch: queries.slice(0, max), rest: queries.slice(max) }
}

/**
 * Has the paste box stopped taking text?
 *
 * `maxLength` is the cheap guard, but a browser truncates silently: the
 * reader sees a list that ends in the middle of a DOI and no reason for it.
 * The pane needs the same fact as a visible, whole sentence of advice. The
 * cap is injected so the rule can be checked without mounting a textarea.
 */
export function pasteAtCap(text: string, cap: number): boolean {
  return Number.isFinite(cap) && cap > 0 && text.length >= cap
}
