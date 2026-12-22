import { normaliseQuery, type SearchScope } from './searchScope'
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
/**
 * The first sentence has to describe the fields the box is actually about to
 * search. The scope selector offers 仅标题 / 仅摘要 / PDF 正文 / 参考文献,
 * and 全文 opens the same input in the full-text view; the old sentence kept
 * promising every bibliography field in all of them. A reader following it
 * built a query for a DOI or a note and got zero hits, which reads exactly
 * like a missing paper. `body` wins over the stored scope because the 全文
 * button changes the view without changing the selector.
 *
 * Leaving both arguments out answers the original two-key sentence, so the
 * reference implementation and its differential test need no change.
 */
export function searchFieldTitle(t: Translator, scope?: SearchScope): string {
  switch (scope) {
    case 'title':
      return t('只搜标题')
    case 'abstract':
      return t('只搜摘要')
    case 'body':
      return t('搜的是 PDF 正文，不查书目字段')
    case 'references':
      return t('搜的是参考文献条目，不查书目字段')
    default:
      return t('标题、作者、期刊、citation key、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记')
  }
}

export function searchBoxTitle(
  t: Translator,
  viewKind?: string,
  scope?: SearchScope
): string {
  return (
    searchFieldTitle(t, viewKind === 'fulltext' ? 'body' : scope) +
    ' · ' +
    t('聚焦后按 ↓ 选最近用过的搜索词')
  )
}

/**
 * The one sentence an empty search box has to offer.
 *
 * `searchFieldTitle` fixed the tooltip but the placeholder beside it still
 * promised every bibliography field in all five scopes. That is the only
 * guidance on screen while the box is empty, and a reader who typed a DOI
 * with 仅标题 selected saw zero hits — indistinguishable from a missing
 * paper. The same `body` precedence as the tooltip applies: 全文 changes the
 * view without changing the selector.
 *
 * Every Chinese key starts with 搜索 so the tool-bar input keeps the stable
 * selector the keyboard and smoke checks use; the whole sentence remains one
 * dictionary key so an English interface does not assemble a mixed line.
 * Pure: no React, no clock, no IPC.
 */
export const SEARCH_PLACEHOLDER_KEY: Record<SearchScope, string> = {
  all: '搜索标题 / 作者 / 期刊 / 摘要 / 标签 / 笔记  (Ctrl+F)',
  title: '搜索标题  (Ctrl+F)',
  abstract: '搜索摘要  (Ctrl+F)',
  body: '搜索 PDF 正文（默认读完整篇）  (Ctrl+F)',
  references: '搜索参考文献条目  (Ctrl+F)'
}

export function searchPlaceholderKey(viewKind?: string, scope?: SearchScope): string {
  return SEARCH_PLACEHOLDER_KEY[viewKind === 'fulltext' ? 'body' : (scope ?? 'all')]
}
