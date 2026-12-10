/**
 * Diagnostics for the quiet start-up annotation pass.
 *
 * The pass answers with one line per paper it could not finish, and the
 * renderer used to throw the whole answer away: a table that could not be
 * read, a client that could not be constructed and a hundred papers whose
 * requests were refused all looked like a successful no-op. The pass stays
 * quiet in the UI — an error banner on every offline launch is worse than a
 * list that is a few hours behind — but a named, bounded line belongs in the
 * console so somebody debugging a real failure has somewhere to start.
 *
 * Only the subject before the first colon is kept. The tail is a raw
 * exception string from the cloud client, which is neither translatable nor
 * safe to paste into a console line the reader might read aloud.
 */

export const ANNOTATION_SKIP_SUBJECTS_SHOWN = 3

export function skipSubject(entry: string): string {
  const colon = entry.indexOf(':')
  return (colon < 0 ? entry : entry.slice(0, colon)).trim() || 'unknown'
}

export function summarizeAnnotationSkips(
  skipped: readonly string[],
  total?: number
): { count: number; subjects: string[] } {
  const subjects: string[] = []
  const seen = new Set<string>()
  for (const entry of skipped) {
    const subject = skipSubject(entry)
    if (seen.has(subject)) continue
    seen.add(subject)
    subjects.push(subject)
    if (subjects.length >= ANNOTATION_SKIP_SUBJECTS_SHOWN) break
  }
  // The main process caps the shipped sample but keeps the real count, so
  // offline launches with hundreds of annotated papers still report the
  // right number without shipping hundreds of raw exception strings.
  return { count: total ?? skipped.length, subjects }
}
