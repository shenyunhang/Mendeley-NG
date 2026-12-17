/**
 * One clipboard write at a time for the whole notes pane.
 *
 * `copying` is a React state the row buttons and the list button all read, so
 * it looks like a pane-wide gate. It was only ever set by `copyRow`: the
 * "copy list" press went straight to `runAcknowledgedAction`. React commits
 * state before the next press can be dispatched, which is why a row copy in
 * flight did disable the list button. The other direction was open — a
 * several-thousand-row clipboard string has its own IPC ceiling, and during
 * it neither the list button nor any row button showed a busy state or
 * refused a second write. Two `copyText` answers racing leave the clipboard
 * holding whichever invocation landed last, while the status line announces
 * a different one.
 *
 * A ref-level claim closes the gap between the press and the state commit:
 * two presses in the same tick cannot both pass. `release` is idempotent so
 * the caller's `.finally` can be the single exit for success, failure and
 * timeout. Nothing here knows about React, Electron or clocks; the pane owns
 * the state, the ceiling and the status line.
 */
export interface ClipboardGate {
  claim: () => boolean
  release: () => void
  isBusy: () => boolean
}

export function createClipboardGate(): ClipboardGate {
  let busy = false
  return {
    claim: () => {
      if (busy) return false
      busy = true
      return true
    },
    release: () => {
      busy = false
    },
    isBusy: () => busy
  }
}
