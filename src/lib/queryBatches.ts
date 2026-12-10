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
