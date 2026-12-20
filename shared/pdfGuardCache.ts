/**
 * When the PDF-source guard may reuse its last answer.
 *
 * `libraryPdfGuard()` is called once per PDF in an export plan and again for
 * "reveal in folder" / "open with the system app". Its answer depends only on
 * the library snapshot and the configured PDF directory. The snapshot is
 * stamp-checked: `loadLibrarySnapshot()` returns the very same object until
 * the file's nanosecond stamp changes, and writes refill the cache from the
 * rows just renamed into place. So identity *is* the freshness rule — the
 * old one-second TTL only made a quiet click after a pause rebuild the
 * normalised Set of 5,700 paths on the main process for no new information.
 *
 * Pure: no Electron, no filesystem, no clock. The caller owns the closure
 * and the trust boundary (`canServePdf`) is untouched.
 */

export interface PdfGuardCache<A> {
  lib: unknown
  pdfDir: string
  allowed: A
}

/** The reusable answer, or null when the snapshot or the directory moved. */
export function pdfGuardCacheHit<A>(
  cache: PdfGuardCache<A> | null | undefined,
  lib: unknown,
  pdfDir: string
): A | null {
  if (!cache || cache.lib !== lib || cache.pdfDir !== pdfDir) return null
  return cache.allowed
}

/** An answer that depends on the snapshot alone, with no directory to name. */
export interface IdentityCache<A> {
  lib: unknown
  allowed: A
}

/**
 * `mendeley://pdf` asks for the normalised set of every `localPdf` path on
 * each range request. That answer depends only on the library snapshot; the
 * protocol handler has no configured directory of its own. The one-second TTL
 * it used to keep rebuilt the whole set once a second for no new information
 * and refused a just-attached PDF for up to a second. Identity is fresher:
 * every write refills the snapshot cache with a new object.
 */
export function identityCacheHit<A>(
  cache: IdentityCache<A> | null | undefined,
  lib: unknown
): A | null {
  if (!cache || cache.lib !== lib) return null
  return cache.allowed
}
