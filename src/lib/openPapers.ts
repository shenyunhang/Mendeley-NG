import type { Doc } from '../../shared/types'
import { MAX_OPEN_PAPERS } from '../../shared/pathPolicy'

/**
 * One paper the reader has opened, kept as a tab in the right pane.
 *
 * The pane still renders a single PdfViewer, so a tab is not a second reader:
 * it is the remembered fact that this paper was opened, at which page, and
 * whether it had a file to show. That is enough to bring it back without
 * keeping a second pdf.js document alive.
 *
 * `doc` is a snapshot rather than an id lookup. A hit can point at a paper
 * that has since been trashed, or at one that the current folder filter no
 * longer lists, and a tab that cannot resolve its own paper is not a tab.
 */
export interface OpenPaper {
  id: string
  doc: Doc
  /** The page a hit pointed at, or null when nothing was specified: the
   *  reader then restores where this paper was last left, which is what an
   *  open from a list or a link has always done. */
  page: number | null
  tab: 'pdf' | 'details'
  /** A preview tab is drawn in italics and is replaced by the next single
   *  click, the way VS Code previews a file from the explorer. A double
   *  click turns it into a permanent tab. */
  preview: boolean
}

/** `tab` is the pane the reader was looking at, passed by the caller when a
 *  new paper is opened: choosing another reference keeps details on details
 *  and PDF on PDF. The default is used when there is no previous pane to
 *  carry over (restoring the tab bar after a restart), and follows the file. */
export function paperEntry(
  d: Doc,
  page: number | null,
  preview: boolean,
  tab: 'pdf' | 'details' = d.localPdf ? 'pdf' : 'details'
): OpenPaper {
  return { id: d.id, doc: d, page, tab, preview }
}

/**
 * Turn a preview tab into a permanent one without moving it. Returns the
 * same array when there is nothing to change, so a stray double click on a
 * folder or a button does not rebuild the tab bar.
 */
export function pinPaper(list: OpenPaper[], id: string): OpenPaper[] {
  const at = list.findIndex((p) => p.id === id)
  if (at < 0 || !list[at]!.preview) return list
  const next = [...list]
  next[at] = { ...next[at]!, preview: false }
  return next
}

/**
 * One set of rules for opening a paper, shared by every entry point:
 *  - a preview replaces the existing preview tab in place, so single
 *    clicking through the library never piles up tabs;
 *  - a permanent tab is never replaced and never degrades back to a
 *    preview when the same paper is single clicked again;
 *  - opening a paper twice with the same id refreshes its page, it does
 *    not append a second tab.
 * The order is the order the papers were opened, which is what makes the
 * tab bar stable while the reader moves between them.
 *
 * The bar is also bounded by the same cap config validation enforces. The
 * renderer used to append forever while `safeConfigPatch` refused an
 * `openPaperIds` array longer than 50 as one invalid key: the 51st tab
 * looked fine on screen, then the whole bar disappeared on the next launch.
 * Keeping the most recent cap-sized suffix makes what is drawn and what is
 * persisted the same answer.
 */
function capped(list: OpenPaper[]): OpenPaper[] {
  return list.length <= MAX_OPEN_PAPERS
    ? list
    : list.slice(list.length - MAX_OPEN_PAPERS)
}

export function upsertPaper(list: OpenPaper[], entry: OpenPaper): OpenPaper[] {
  const at = list.findIndex((p) => p.id === entry.id)
  if (at >= 0) {
    const next = [...list]
    next[at] = { ...entry, preview: entry.preview && next[at]!.preview }
    return next
  }
  if (entry.preview) {
    const previewAt = list.findIndex((p) => p.preview)
    if (previewAt >= 0) {
      const next = [...list]
      next[previewAt] = entry
      return next
    }
  }
  return capped([...list, entry])
}

export function removePaper(list: OpenPaper[], id: string): OpenPaper[] {
  return list.filter((p) => p.id !== id)
}

/**
 * The tab to show after one is closed. Only the caller knows whether the
 * closed tab was the active one, so it asks only in that case. A neighbour
 * is preferred over the first tab: closing the middle paper of three should
 * leave the reader on the one next to it, not jump back to the start.
 */
export function nextActivePaper(list: OpenPaper[], closedId: string): OpenPaper | null {
  const at = list.findIndex((p) => p.id === closedId)
  if (at < 0) return null
  const remaining = removePaper(list, closedId)
  if (!remaining.length) return null
  return remaining[Math.min(at, remaining.length - 1)] ?? null
}

/**
 * Where focus belongs after a close button disappears with its tab.
 *
 * A keyboard reader who Tabs to `×` and presses Enter loses the focused
 * element on the same render, so the next Tab starts at the top of the
 * window. Closing the tab on screen hands the neighbour its label; closing
 * any other tab leaves the reader on the tab that was already active. The
 * caller decides whether the press really had focus, this rule only names
 * the destination.
 */
export function paperTabFocusId(
  list: OpenPaper[],
  closedId: string,
  activeId: string | null
): string | null {
  if (activeId !== closedId) return activeId
  return nextActivePaper(list, closedId)?.id ?? null
}

/**
 * Rebuild the tab bar from what survived a restart.
 *
 * Only ids are persisted, not the Doc snapshots: a paper that was synced,
 * edited or trashed between two runs has to be read back from the current
 * library, not resurrected from an old copy. A paper that is no longer in
 * the library is dropped rather than shown as a tab that resolves to nothing.
 *
 * The page is not persisted either. `page: null` is the existing signal that
 * the reader restores where this paper was last left, which reading.json
 * already holds across sessions.
 *
 * Every restored tab is permanent. A preview tab means "the next single
 * click replaces me", which is not how a paper the reader deliberately left
 * open last session should behave on the first click of this one.
 */
export function restoreOpenPapers(
  ids: readonly string[],
  activeId: string | null,
  docs: readonly Doc[]
): { list: OpenPaper[]; active: OpenPaper | null } {
  const byId = new Map(docs.map((d) => [d.id, d]))
  const seen = new Set<string>()
  const list: OpenPaper[] = []
  // Config validation refuses a longer array as one key; a hand-edited file
  // or an older caller should still get the first cap-sized prefix rather
  // than a bar of thousands of DOM nodes.
  for (const id of ids.slice(0, MAX_OPEN_PAPERS)) {
    if (!id || seen.has(id)) continue
    const doc = byId.get(id)
    if (!doc) continue
    seen.add(id)
    list.push(paperEntry(doc, null, false))
  }
  return { list, active: list.find((p) => p.id === activeId) ?? list[0] ?? null }
}

/**
 * The two config keys the tab bar writes. An active id outside the list is
 * stored as an empty string rather than null: config:set drops null values,
 * which would leave the previous session's active id in the file.
 */
export function openPaperConfigFor(
  list: readonly OpenPaper[],
  activeId: string | null
): { openPaperIds: string[]; activePaperId: string } {
  const openPaperIds = list.slice(-MAX_OPEN_PAPERS).map((p) => p.id)
  return {
    openPaperIds,
    // The active id must be one of the ids actually written. A list handed
    // in from an older caller could still exceed the cap, and naming a tab
    // that config validation dropped would restore the wrong paper.
    activePaperId: activeId && openPaperIds.includes(activeId) ? activeId : ''
  }
}
