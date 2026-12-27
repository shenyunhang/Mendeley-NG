/**
 * One composition guard for every "Enter commits" field.
 *
 * A CJK reader confirms an IME candidate with Enter. `e.key` is still
 * `'Enter'` on that press, so every field that treats Enter as "save this
 * value" used to commit the half-finished pinyin and close the editor on the
 * very key that was meant to finish the word. Several of those fields write
 * to the library, the cloud or the full-text index, so the wrong value did
 * not just flash on screen. `maxLength` and the clip-on-change rules cannot
 * help: they bound the *value*, not the *key*.
 *
 * Chromium marks the confirming press with `isComposing`, and older
 * Chromium/Electron builds answer with keyCode 229 instead. React puts both
 * on `nativeEvent`; a plain window listener puts them on the event itself.
 * The structural shape below accepts either without importing React or DOM
 * types into this pure module, so fixed-input tests need no browser event.
 *
 * Pure: no React, no Electron, no DOM side effects, no clock. The caller
 * still owns preventDefault, stopPropagation and the actual commit.
 */

/** The legacy Chromium keyCode for a key consumed by an input method. */
export const COMPOSITION_KEY_CODE = 229

/** The shape of a keyboard event this rule needs. React's synthetic event
 *  fits through `nativeEvent`; a native DOM keydown event fits directly. */
export interface CompositionKeyEvent {
  key: string
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
}

/** An active composition owns the key until it finishes. */
export function isComposingKey(e: CompositionKeyEvent): boolean {
  if (e.isComposing === true || e.nativeEvent?.isComposing === true) return true
  const code = e.keyCode ?? e.nativeEvent?.keyCode
  return code === COMPOSITION_KEY_CODE
}

/** Enter submits a field only when no composition is being confirmed. */
export function shouldCommitOnEnter(e: CompositionKeyEvent): boolean {
  return e.key === 'Enter' && !isComposingKey(e)
}

/** The shape an Escape dismissal needs, on top of the composition fields. */
export interface EscapeKeyEvent extends CompositionKeyEvent {
  repeat?: boolean
  target?: unknown
  currentTarget?: unknown
}

/**
 * One Escape answers one layer, once, on the surface that owns the key.
 *
 * `isActivationKey` already carries the repeat and target checks for Enter
 * and Space, but the four Escape branches in the reader still compared
 * `e.key` by hand. A held Escape dismissed the same surface repeatedly, a
 * CJK composition's cancelling Escape closed a card mid-candidate, and an
 * Escape bubbling out of a child control closed its parent card without
 * handing the caret anywhere. The caller still owns preventDefault and
 * stopPropagation, exactly as it does for `shouldCommitOnEnter`.
 */
export function isSingleEscapePress(e: EscapeKeyEvent): boolean {
  return e.key === 'Escape' && !isComposingKey(e) &&
    e.repeat !== true && e.target === e.currentTarget
}

/**
 * The window-level capture listeners owned by a floating layer cannot use
 * `isSingleEscapePress`: their `currentTarget` is `window` while `target` is
 * the DOM node under the caret, so that rule would refuse every real press.
 * They still need the same one-press-one-layer answer. A held Escape reaches
 * the same listener many times before React commits the effect cleanup, so
 * without the repeat gate one long press cancelled the whole confirm queue,
 * re-focused the menu opener once per repeat and swallowed the Escape meant
 * for the layer underneath. A CJK composition's cancelling Escape belongs to
 * the input method, not to the layer.
 */
export function isCaptureEscapePress(e: EscapeKeyEvent): boolean {
  return e.key === 'Escape' && !isComposingKey(e) && e.repeat !== true
}

/** The PDF find bar walks hits with F3 / Shift+F3, or with Enter while the
 *  caret is in the find box itself. The window listener is in capture, so a
 *  press it does not own must not be prevented here either: F3 over the
 *  library search box and Enter over the note box belong to those fields.
 *  Returns the walk direction, or null when the key belongs elsewhere. */
export interface FindWalkKeyEvent extends CompositionKeyEvent {
  shiftKey?: boolean
  targetIsFindInput: boolean
  /** The event happened inside the reader pane, not in another pane. */
  targetIsMine: boolean
}

export function findWalkDelta(e: FindWalkKeyEvent): number | null {
  if (isComposingKey(e)) return null
  if (e.key === 'F3') return e.targetIsMine ? (e.shiftKey ? -1 : 1) : null
  if (e.key === 'Enter' && e.targetIsFindInput) return e.shiftKey ? -1 : 1
  return null
}
