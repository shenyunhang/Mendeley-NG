/**
 * The line a busy gate owes the reader when it swallows a press.
 *
 * The details pane disables its star, read and folder chip controls while a
 * cloud PATCH is out, but the tag box and the folder dropdown still take a
 * press and call the same `setFlags` / folder delegate. Those two delegates
 * answer `if (busy) return`, so a tag typed and committed during the wait
 * stayed visible in the box, vanished on the next render and never produced a
 * message or a retry hint. `actionGuard` already states the rule for the
 * window-level gates: a second press must explain itself instead of being
 * silent. This is the same decision for the pane's two local gates.
 *
 * A repeated press on an unchanged line does not write state again: the pane
 * owns nine keystroke-driven states and re-renders on every character, so
 * another `setMsg` on each refusal would rebuild the whole pane for nothing.
 *
 * Pure: no React, no IPC, no clock.
 */

export interface RefusalLine {
  text: string
  kind: 'err'
}

export function pressRefusal(
  busy: boolean,
  currentLine: string | null,
  text: string
): RefusalLine | null {
  return busy && currentLine !== text ? { text, kind: 'err' } : null
}
