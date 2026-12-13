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
