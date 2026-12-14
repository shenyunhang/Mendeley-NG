/** "Doe, Jane" keeps the surname first; a name with no comma is read
 *  surname-last ("Jane Doe"). Shared by the RIS and EndNote XML readers so
 *  the two importers cannot drift apart. */
interface PersonName {
  last_name: string
  first_name: string
}

export function splitPersonName(raw: string): PersonName {
  const parts = raw.split(',')
  if (parts.length > 1) {
    return { last_name: parts[0].trim(), first_name: parts.slice(1).join(',').trim() }
  }
  const p = raw.split(/\s+/)
  return { last_name: p[p.length - 1], first_name: p.slice(0, -1).join(' ') }
}

/**
 * One whole author list, with empty names dropped. An Atom `<name>` and a
 * Crossref organisation `name` can both arrive blank; a row with no surname
 * is not an author, and letting it through wrote an empty name into the
 * library. Order and repeated names are kept: the feed's order is the
 * published author order, which a Set would silently change.
 */
export function personNames(raws: Iterable<string>): PersonName[] {
  const out: PersonName[] = []
  for (const raw of raws) {
    const name = splitPersonName(raw.trim())
    if (name.last_name) out.push(name)
  }
  return out
}

/**
 * A whole author *line*, not a whole author feed.
 *
 * BibTeX splits on `and`, the details form on `;`, and the RIS / Atom feeds
 * hand over one name at a time. Those three callers used to carry their own
 * copy of the same loop: split, trim, drop blanks, then the comma-or-space
 * rule above. Two of the copies destructured `p.split(',')` into two names,
 * so `"Doe, Jane, Q"` silently lost the `, Q` suffix that `splitPersonName`
 * keeps, and a suffix in a BibTeX author meant a different author landed in
 * the library than in an imported RIS record.
 *
 * The optional transform exists because BibTeX fields are TeX-escaped and the
 * details form is plain text. It is applied to the two answers, never to the
 * piece before splitting, so escaping cannot change where a comma sits.
 */
export function parsePersonNames(
  text: string,
  separator: string | RegExp,
  transform: (s: string) => string = (s) => s
): PersonName[] {
  const out: PersonName[] = []
  for (const raw of text.split(separator)) {
    const piece = raw.trim()
    if (!piece) continue
    const name = splitPersonName(piece)
    const last_name = transform(name.last_name)
    if (!last_name) continue
    out.push({ last_name, first_name: transform(name.first_name) })
  }
  return out
}
