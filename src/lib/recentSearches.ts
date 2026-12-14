import { normaliseQuery } from './searchScope'
import type { Translator } from './i18n'

/**
 * The search box's own history.
 *
 * A word that took some finding is worth one press to find again: research
 * sessions come back to the same author, the same title fragment and the same
 * phrase in a PDF body. This is a small bounded list of the terms already
 * typed, persisted with the other preferences and offered by the input as
 * suggestions, so no new menu, panel or account is needed to use it.
 *
 * Pure rules: nothing here knows about React, Electron or config.json. The
 * renderer decides when a term has settled, the config writer decides when
 * it goes to disk.
 */

/** Enough to cover a session's real terms without turning the dropdown into
 *  a second result list. Bounded in the main-process config whitelist too. */
export const MAX_RECENT_SEARCHES = 12

/** A search term is a word or a phrase, not a pasted abstract. */
export const MAX_RECENT_SEARCH_LENGTH = 120

/** Only a settled term is worth remembering. */
export const MIN_RECENT_SEARCH_LENGTH = 2

/** Quiet time before a term goes to disk. Long enough that typing one phrase
 *  never rewrites config.json once per character. */
export const RECENT_SEARCH_SETTLE_MS = 900

/** Discard junk from a config written by hand or by an older version. */
export function restoreRecentSearches(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const term = value.trim().replace(/\s+/g, ' ')
    if (term.length < MIN_RECENT_SEARCH_LENGTH || term.length > MAX_RECENT_SEARCH_LENGTH) continue
    const key = normaliseQuery(term)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(term)
    if (out.length >= MAX_RECENT_SEARCHES) break
  }
  return out
}

/**
 * Put `term` first. The same word in a different case or with different
 * spacing is the same search, so it moves rather than duplicates; the display
 * keeps the spelling the reader just used. When nothing changes the returned
 * list is equal element by element, so the caller can compare it and skip
 * both a state write and a disk write.
 */
export function rememberRecentSearch(
  list: readonly string[] | undefined,
  term: string,
  limit = MAX_RECENT_SEARCHES
): string[] {
  const base = restoreRecentSearches([...(list ?? [])])
  const clean = term.trim().replace(/\s+/g, ' ')
  if (clean.length < MIN_RECENT_SEARCH_LENGTH || clean.length > MAX_RECENT_SEARCH_LENGTH) {
    return base
  }
  const key = normaliseQuery(clean)
  if (!key) return base
  const rest = base.filter((s) => normaliseQuery(s) !== key)
  const next = [clean, ...rest].slice(0, Math.max(1, limit))
  return next.length === base.length && next.every((s, i) => s === base[i]) ? base : next
}

/**
 * The two-sentence tooltip on the search box. It names every field the box
 * looks in and then says how to get the history back. Both halves are whole
 * dictionary keys, so the sentence reads in the interface language. The
 * translator only changes when the language does: memoising one string is
 * cheaper than two dictionary lookups (each with an interpolation pass) on
 * every keystroke in the box the tooltip describes.
 */
export function searchBoxTitle(t: Translator): string {
  return (
    t('标题、作者、期刊、citation key、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记') +
    ' · ' +
    t('聚焦后按 ↓ 选最近用过的搜索词')
  )
}
