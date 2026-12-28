import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isWithinLength, MAX_EXPORT_PATH_LENGTH, MAX_PDF_NAME_TEMPLATE } from './ipcInputCaps'

/** Candidate names for `wanted` inside `dir`, in the order they are tried.
 *  Two papers can legitimately want the same name, and the caller has to move
 *  to the next candidate rather than overwrite an existing PDF. */
export function* pdfCandidates(dir: string, wanted: string): Generator<string> {
  // The two production callers clean `wanted` with `pdfNameFor`, but the three
  // writers below all join the raw arguments and hand the result to the fs.
  // Owning the length domain here means a later caller cannot skip the naming
  // rule and still reach `path.join`; an over-long pair yields no candidates,
  // which every caller already answers as `null` (never a truncating rename).
  if (
    !isWithinLength(dir, MAX_EXPORT_PATH_LENGTH) ||
    !isWithinLength(wanted, MAX_PDF_NAME_TEMPLATE)
  ) return
  yield path.join(dir, wanted)
  for (let n = 2; n < 50; n++) {
    yield path.join(dir, wanted.replace(/\.pdf$/, ` (${n}).pdf`))
  }
}

/** A free path for `wanted` inside `dir`, or null when every candidate is
 *  taken.  `exists` is injectable so the naming rule can be checked without a
 *  real directory.  This only answers a question about names: writing bytes
 *  belongs to writeUniquePdf, which claims the name atomically. */
export function uniquePdfPath(
  dir: string,
  wanted: string,
  exists: (p: string) => boolean = (p) => fs.existsSync(p)
): string | null {
  for (const candidate of pdfCandidates(dir, wanted)) {
    if (!exists(candidate)) return candidate
  }
  return null
}

/** Write `buf` under the first free candidate name and return the path used.
 *
 *  `flag: 'wx'` makes "is this name free" and "claim it" one operation.
 *  Checking with existsSync first and writing afterwards lets two concurrent
 *  imports be handed the same free path, and the second silently overwrites
 *  the first paper's bytes -- the exact failure the unique-name rule exists
 *  to prevent.  EEXIST means somebody else won the race, so try the next
 *  candidate; any other error belongs to the caller. */
export function writeUniquePdf(
  dir: string,
  wanted: string,
  buf: Uint8Array
): string | null {
  for (const candidate of pdfCandidates(dir, wanted)) {
    try {
      fs.writeFileSync(candidate, buf, { flag: 'wx' })
      return candidate
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  return null
}

/**
 * The same atomic claim, with the disk wait off the main process.
 *
 * A PDF can be tens of megabytes. Both IPC callers are already async and have
 * been careful to await every other filesystem operation; doing the last,
 * largest write with `writeFileSync` still stopped progress events, window
 * controls and the rest of the queue for the length of that syscall.
 * `flag: 'wx'` keeps "is this name free" and "claim it" one operation, so
 * two concurrent imports still cannot be handed the same path. The
 * synchronous version above stays for the tests that check the race itself.
 */
export async function writeUniquePdfAsync(
  dir: string,
  wanted: string,
  buf: Uint8Array
): Promise<string | null> {
  for (const candidate of pdfCandidates(dir, wanted)) {
    try {
      await fsp.writeFile(candidate, buf, { flag: 'wx' })
      return candidate
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  return null
}
