import { createViewGeneration } from './viewGeneration'

/**
 * One rule for an answer that is allowed to speak only about the surface
 * that opened it.
 *
 * A scope or view can be left and re-entered without changing the word that
 * describes it. Comparing that word would let a stale answer from before the
 * round trip through: an error bar raised on a PDF that had nothing to do
 * with the failed index, a 停止改名失败 line on the settings sheet, or a
 * 这条仍在回收站里 banner that stays on screen for the next visit to the bin.
 * `createViewGeneration` advances a number on every change of value, so the
 * answer checks the generation it started from instead.
 *
 * Visibility is its own fact: the guide can be dismissed, or a panel closed,
 * without the view kind changing at all.
 *
 * No React, no timers and no IPC here: `observe` runs on every render and is
 * idempotent, and the interleaving can be checked by hand.
 */
export function answerBelongsToSurface(
  from: number,
  current: number,
  surfaceVisible: boolean
): boolean {
  return surfaceVisible && from === current
}

export function createAnswerSurface(initial: string) {
  const views = createViewGeneration(initial)
  let visible = false
  return {
    /** Runs on every render; `set` is idempotent for an unchanged value. */
    observe(value: string, surfaceVisible: boolean) {
      views.set(value)
      visible = surfaceVisible
    },
    read(): number {
      return views.read()
    },
    mayReport(from: number): boolean {
      return answerBelongsToSurface(from, views.read(), visible)
    },
    value(): string {
      return views.view()
    }
  }
}
