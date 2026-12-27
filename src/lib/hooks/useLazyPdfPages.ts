import { useCallback, useEffect, useRef, useState } from 'react'
import type * as pdfjs from 'pdfjs-dist'
import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { createLazyPages, type LazyPages } from '../lazyPages'
import { createPageWalk } from '../pageWalk'
import { createLazyPageScope } from '../lazyPageScope'
import { pruneLazyPageValues, setLazyPageValue } from '../lazyPageValues'

/**
 * One open PDF's per-page values, read lazily and only once per page.
 *
 * Links and citation markers both used to carry a line-by-line copy of this
 * hook: a `known` ref mirroring the values so an effect in the same commit can
 * see them, a `busy` set owned by the background walk, `createLazyPages` for
 * the guarded single-page reads, neighbours warmed in single-page mode and
 * `createPageWalk` in continuous mode.  What differed was only what a page
 * read returns, how far the paper goes, and (for the references) extra state
 * that has to be thrown away with the document.  Those are the arguments
 * below; the machinery lives here once.
 *
 * `lastPage` is the highest page that may be read.  0 disables both the
 * single-page reads and the walk -- a reference list found on page one, or no
 * list at all, has no body pages to offer.
 */
export function useLazyPdfPages<T>(o: {
  pdf: pdfjs.PDFDocumentProxy | null
  continuous: boolean
  page: number
  docKey: string | undefined | null
  lastPage: number
  load: (pdf: pdfjs.PDFDocumentProxy, page: number) => Promise<T[]>
  /** Extra cleanup on a document change; held in a ref so it is not a dep. */
  onReset?: () => void
}): { values: Record<number, T[]>; ensure: (n: number) => void } {
  const { pdf, continuous, page, lastPage } = o
  const [values, setValues] = useState<Record<number, T[]>>({})
  const known = useRef<Record<number, T[]>>({})
  known.current = values
  /** The background walk in continuous mode owns its own page claims. */
  const busy = useRef(new Set<number>())

  /** The loader and the extra reset live behind refs: neither is a React
   *  dependency of the effects below, just as the two module-level loaders
   *  and the inline setList never were. */
  const loadRef = useRef(o.load)
  loadRef.current = o.load
  const onResetRef = useRef(o.onReset)
  onResetRef.current = o.onReset
  /** The visible page is read inside state updaters, which may run a tick
   *  later than the effect that started the walk. A ref keeps the window
   *  centred on the page on screen without making `page` a dependency of
   *  the walk itself. */
  const pageRef = useRef(o.page)
  pageRef.current = o.page

  /** The path alone is not the document's identity: 「重试打开」 and two rows
   *  pointing at the same file both load a fresh pdf.js proxy without the
   *  path changing. Observed during render, so every effect and promise in
   *  this commit sees the new id (see lazyPageScope.ts). */
  const scope = useRef(createLazyPageScope())
  scope.current.observe({ key: o.docKey, pdf })
  const docId = scope.current.docKey()

  /** The lazy single-page reads. A read is a promise: clearing `values` on a
   *  document change cannot stop a read for the old PDF from landing a moment
   *  later, so it needs a generation of its own (see lazyPages.ts). The
   *  answer's `doc` gives the second check: invalidation is what stops the
   *  write, and the id says which paper the value is about. */
  const lazy = useRef<LazyPages<string, T[]> | null>(null)
  if (lazy.current === null) {
    lazy.current = createLazyPages<string, T[]>(
      (a) => {
        if (a.doc !== scope.current.docKey()) return
        setValues((prev) => setLazyPageValue(prev, a.page, a.value, pageRef.current))
      },
      []
    )
  }

  // A different document makes every value wrong. Clear `known` here, not only
  // through setValues: the effects below run in the same commit and would
  // otherwise still see the previous paper's page numbers and skip fetching.
  useEffect(() => {
    lazy.current?.invalidate()
    known.current = {}
    setValues({})
    busy.current.clear()
    onResetRef.current?.()
  }, [docId])

  // Unmount is a document change too. Without this, a page read that settles
  // after the reader closes calls setState on an unmounted component and
  // keeps the old PDF's values referenced for as long as the promise lives.
  useEffect(() => () => lazy.current?.invalidate(), [])

  const ensure = useCallback(
    (n: number) => {
      if (!pdf || !lastPage || n < 1 || n > lastPage) return
      if (known.current[n] !== undefined || busy.current.has(n)) return
      lazy.current?.read(docId, n, (p) => loadRef.current(pdf, p))
    },
    [pdf, lastPage, docId]
  )

  useEffect(() => {
    if (!pdf || !lastPage) return
    // The continuous walk reads a page once. A page whose answer left the
    // window must be readable again when the reader scrolls back to it, so
    // this ensure runs in both modes; `ensure` still skips pages the walk
    // owns or a lazy read already has in flight.
    void ensure(page)
    if (continuous) return
    void ensure(page + 1)
    void ensure(page - 1)
  }, [pdf, continuous, page, lastPage, ensure])

  // The batching rule lives in pageWalk.ts: one write per screenful, because
  // every write rebuilds a column holding the values of every page so far.
  // The window rule in lazyPageValues.ts is what bounds that rebuild.
  // This hook supplies only what belongs to it -- which pages are already
  // claimed, when the effect has been cleaned up, and where the result goes.
  useEffect(() => {
    if (!pdf || !continuous || !lastPage) return
    let dead = false
    const walk = createPageWalk<T>({
      isDead: () => dead,
      isClaimed: (n) =>
        known.current[n] !== undefined ||
        busy.current.has(n) ||
        !!lazy.current?.isBusy(n),
      claim: (n) => busy.current.add(n),
      release: (n) => busy.current.delete(n),
      publish: (batch) =>
        setValues((prev) => pruneLazyPageValues(prev, batch, pageRef.current))
    })
    // The walk swallows a failed page read on its own, but `consume` reaches
    // `setValues`' updater, which can throw. `consumeOrderedBatches` awaits
    // `consume`, so that throw rejects the walk; without a handler the
    // window's unhandledrejection listener would put "有个操作没能完成" on
    // screen for an optional background read that nobody asked for. Claims
    // are already released in the walk's own finally.
    void walk.walk(lastPage, (n) => loadRef.current(pdf, n))
      .catch((e: unknown) => ignoreFailure(FAILURE.pageWalkOptional, e))
    return () => {
      dead = true
    }
  }, [pdf, continuous, lastPage])

  return { values, ensure }
}
