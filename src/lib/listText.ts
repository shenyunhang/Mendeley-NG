/**
 * The little text lists a reader edits by hand.
 *
 * Keywords and tags arrive as one comma-separated line, BibTeX keywords may
 * use either a comma or a semicolon, and the details form has to decide
 * whether the line it just read is the list already on the paper. Three
 * callers had three copies of the split-trim-filter rule, and the equality
 * check compared `list.join('|')` — a tag containing a `|` could therefore
 * look unchanged when it was not, and the cloud PATCH that would have saved
 * it was skipped.
 */

/** A separator may be one string or a character-class regex. */
export function splitList(text: string, separator: string | RegExp = ','): string[] {
  return text.split(separator).map((s) => s.trim()).filter(Boolean)
}

/** Order matters for tags, so this is an element-wise answer, not a set. */
export function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
