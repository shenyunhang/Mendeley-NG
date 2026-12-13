/**
 * One shared answer for "nothing is expanded yet".
 *
 * The three hit panes keep their expanded ids in a `{ key, ids }` pair so a
 * new query starts folded. Every render where that key does not match built
 * a fresh empty `Set` — including the re-renders that reach a pane through
 * its parent — and then asked `.has()` on it for every visible row. The set
 * is never written to: the panes replace it with a new `Set` on toggle, so
 * a single module-level read-only instance is enough and allocates nothing
 * on the common path. Same idea as `NO_HITS` in `useFullText.ts` and
 * `NO_PAGE_ANNOTATIONS` in the reader.
 */
export const NO_IDS: ReadonlySet<string> = new Set<string>()
