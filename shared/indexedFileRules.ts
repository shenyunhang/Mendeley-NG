/**
 * Rules the two PDF indexes share.
 *
 * `fulltext.ts` indexes the first pages of every paper into an append-only
 * corpus; `refsindex.ts` indexes the last pages into a per-paper cache. They
 * store different things and recover from interruption differently, but they
 * agree on three questions: has this file changed, how much of a sentence
 * belongs around a hit, and is it time to tell the window about progress.
 * Those three used to be answered twice, with slightly different literals.
 *
 * Everything here is pure. Neither index should have to be launched, mocked
 * or given a real PDF to prove that its idea of "the same file" agrees with
 * the other one's.
 */

export interface IndexedFileStamp {
  mtime: number
  size: number
  /** Only the append path tracks the path; see `sameIndexedFile`. */
  file?: string
}

/**
 * Whether a cached entry still describes the file now on disk.
 *
 * `mtime` is floored by both callers, because file systems report it with
 * different precision. Passing `file` opts into the stricter rule: an append
 * into the shared corpus must re-read a paper that was renamed or re-attached,
 * while a rebuild and the references cache only need the moment and the size.
 * An entry written before the field existed has no path, so it can never
 * satisfy the stricter rule.
 */
export function sameIndexedFile(
  prev: IndexedFileStamp | null | undefined,
  mtime: number,
  size: number,
  file?: string
): boolean {
  if (!prev) return false
  if (prev.mtime !== mtime || prev.size !== size) return false
  return file === undefined || prev.file === file
}

/** A readable slice around a hit, with ellipses only where text was cut,
 *  plus the position of the match inside it. */
export interface SnippetCut {
  /** The readable slice; identical to `snippetAround`. */
  text: string
  /** Where the matched words begin in `text`, or -1 if folding removed them. */
  offset: number
  /** How many characters of `text` the match covers after folding. */
  length: number
}

/**
 * The snippet and the position of the word that found it.
 *
 * The result used to carry only the string, so the renderer had to locate the
 * match again with `indexOf`. That finds the *first* occurrence, not the one
 * the index matched: context before a hit often repeats the same term, a
 * bibliography can hold four identical-looking windows for one paper, and the
 * two search panels disagreed about whether an exact hit is marked at all.
 * Folding happens after slicing, so the offset is translated through the same
 * fold by keeping the source position of every surviving character.
 *
 * Optional in the IPC shape: caches written before this existed still load,
 * and a consumer without an offset falls back to the old guess.
 *
 * Whitespace is folded after slicing, never before: offsets from the corpus
 * are UTF-16 positions into the original text, and a folded copy has
 * different ones. `before` and `after` stay parameters because the two
 * indexes chose different amounts of context on purpose.
 */
export function snippetAroundWithOffset(
  text: string,
  at: number,
  len: number,
  before: number,
  after: number,
  entry?: { start: number; len: number }
): SnippetCut {
  // The two callers pass `indexOf` results, which are in range by
  // construction. A cached or replayed offset can still be NaN, negative or
  // Infinity: `slice` would quietly clamp NaN to 0, the folding loop would
  // walk a whole corpus for an enormous `len`, and `origins[i] + from` would
  // never name a match. Refuse those readings before any allocation.
  if (![at, len, before, after].every(Number.isFinite) ||
      len < 0 || before < 0 || after < 0 || at < 0 || at > text.length) {
    return { text: '', offset: -1, length: 0 }
  }
  // Bound the context before slicing, without copying an entire paper. Only
  // omitted text in this entry warrants an ellipsis, not an adjacent paper.
  const startOfText = entry?.start ?? 0
  const endOfText = entry ? Math.min(text.length, entry.start + entry.len) : text.length
  if (entry && (!Number.isSafeInteger(startOfText) || !Number.isSafeInteger(entry.len) ||
      startOfText < 0 || at < startOfText || at + len > endOfText)) {
    return { text: '', offset: -1, length: 0 }
  }
  const from = Math.max(startOfText, at - before)
  const to = Math.min(endOfText, at + len + after)
  const raw = text.slice(from, to)
  let folded = ''
  const origins: number[] = []
  let spaceAt = -1
  for (let i = 0; i < raw.length; i++) {
    if (/\s/.test(raw[i])) {
      if (folded.length && spaceAt < 0) spaceAt = i
      continue
    }
    if (spaceAt >= 0) {
      folded += ' '
      origins.push(spaceAt)
      spaceAt = -1
    }
    folded += raw[i]
    origins.push(i)
  }
  let start = 0
  let end = folded.length
  while (start < end && folded[start] === ' ') start++
  while (end > start && folded[end - 1] === ' ') end--
  let first = -1
  let last = -1
  for (let i = start; i < end; i++) {
    const origin = origins[i] + from
    if (origin >= at && origin < at + len) {
      if (first < 0) first = i
      last = i
    }
  }
  const prefix = from > startOfText ? '…' : ''
  const suffix = to < endOfText ? '…' : ''
  return {
    text: prefix + folded.slice(start, end) + suffix,
    offset: first < 0 ? -1 : prefix.length + first - start,
    length: first < 0 ? 0 : last - first + 1
  }
}

/** The readable slice alone, for callers that do not mark a match. */
export function snippetAround(
  text: string,
  at: number,
  len: number,
  before: number,
  after: number
): string {
  return snippetAroundWithOffset(text, at, len, before, after).text
}

/**
 * Whether a progress message is due. Progress is a UI hint, not an event per
 * paper: a re-run over cached documents otherwise sends hundreds of messages
 * a second and freezes both processes. `force` is the final message of a run.
 *
 * The clock is `Date.now()`, not a monotonic one: an NTP correction, a laptop
 * waking from sleep or a manually changed system clock can move it backwards
 * by minutes during a build that itself takes minutes. `now - lastPing` is
 * then negative for every beat, so the bar, the checkpoint and the heartbeat
 * the window watches all go quiet while the papers keep being read. A clock
 * that went backwards cannot prove that a budget elapsed, so the honest answer
 * is to publish and re-anchor `lastPing` on the new time. The caller already
 * stores `now` only when this returns true, so the next beat starts a fresh
 * budget and the throttle resumes without a restart.
 */
export function progressAllowed(
  lastPing: number,
  now: number,
  minMs: number,
  force = false
): boolean {
  return force || now < lastPing || now - lastPing >= minMs
}
