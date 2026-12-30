/** Numeric semver comparison for the release gate, with no npm dependency.
 *
 *  String comparison would rank "0.1.9" above "0.1.10"; the gate needs the
 *  numeric answer when it compares the pushed tag with the online latest
 *  release. Prerelease identifiers follow the semver precedence rules.
 */
/** `Number` folds anything above 2^53 into the same double and turns a long
 *  enough segment into Infinity. The gate uses `compareSemver(next, current)
 *  <= 0` as its only "did the version advance" verdict, so two tags that fold
 *  to the same number can be reported as equal while a prerelease comparison
 *  of two folded identifiers silently inverts. Refuse out-of-domain tags
 *  instead of letting them reach the monotonicity answer. [推断] */
const MAX_PRERELEASE_IDENTIFIERS = 8
const MAX_PRERELEASE_IDENTIFIER_CHARS = 40

export function parseSemver(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(text).trim())
  if (!m) return null
  const core = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (!core.every(Number.isSafeInteger)) return null
  const pre = m[4] ? m[4].split('.') : []
  if (pre.length > MAX_PRERELEASE_IDENTIFIERS ||
      pre.some((id) => id.length > MAX_PRERELEASE_IDENTIFIER_CHARS ||
        (/^\d+$/.test(id) && !Number.isSafeInteger(Number(id))))) return null
  return { core, pre }
}

export function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1
  }
  if (!a.pre.length && !b.pre.length) return 0
  if (!a.pre.length) return 1
  if (!b.pre.length) return -1
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    if (a.pre[i] === undefined) return -1
    if (b.pre[i] === undefined) return 1
    const an = /^\d+$/.test(a.pre[i]), bn = /^\d+$/.test(b.pre[i])
    if (an && bn) { if (+a.pre[i] !== +b.pre[i]) return +a.pre[i] < +b.pre[i] ? -1 : 1 }
    // semver 11.4.3: numeric identifiers always have lower precedence than
    // non-numeric ones, so never fall through to a string comparison here.
    else if (an !== bn) return an ? -1 : 1
    else if (a.pre[i] !== b.pre[i]) return a.pre[i] < b.pre[i] ? -1 : 1
  }
  return 0
}
