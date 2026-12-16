/**
 * Which PDF a lazy page read belongs to.
 *
 * `createLazyPages` already keeps a generation so an invalidated read cannot
 * write, and its `PageAnswer.doc` was meant to say which document the value
 * came from. The hook that owns it, though, handed it `docKey` (the local
 * file path) and discarded the field, and reset itself on `docKey` alone.
 *
 * A path is not the document's identity. 「重试打开」 and two catalogue rows
 * pointing at the same local PDF both tear down the reader and load a fresh
 * pdf.js proxy while the path stays put. In that case no reset happens:
 * `known` still holds the previous paper's links and citation markers, the
 * reference list is not cleared, and `isClaimed` skips every page of the new
 * PDF until a genuinely different path is opened. The reader therefore draws
 * the old paper's link hotspots and `[n]` rings over the new paper.
 *
 * The scope below turns the pair (path, pdf proxy) into one opaque id. It is
 * meant to be observed during render, like `createDocumentScope.switchTo`, so
 * effects and promises in the same commit see the new identity immediately.
 * An epoch in the id distinguishes A -> B -> A from never having left A.
 */

export interface LazyPageIdentity {
  key: string | undefined | null
  /** Opaque identity of the pdf.js proxy; no PDF API is read here. */
  pdf: unknown
}

export function sameLazyPageIdentity(
  a: LazyPageIdentity,
  b: LazyPageIdentity
): boolean {
  return a.key === b.key && a.pdf === b.pdf
}

/** An epoch, not a hash: two visits to the same path must differ. */
export function lazyPageDocKey(key: string | undefined | null, epoch: number): string {
  return `${epoch}:${key ?? ''}`
}

export interface LazyPageScope {
  /** Call during render. True only when the open PDF really changed. */
  observe(next: LazyPageIdentity): boolean
  /** The id handed to every read started under the current identity. */
  docKey(): string
}

export function createLazyPageScope(): LazyPageScope {
  let current: LazyPageIdentity | null = null
  let epoch = 0
  return {
    observe(next) {
      if (current && sameLazyPageIdentity(current, next)) return false
      current = next
      epoch += 1
      return true
    },
    docKey() {
      return lazyPageDocKey(current?.key, epoch)
    }
  }
}
