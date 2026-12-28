import path from 'node:path'

import { loadCitationCounts } from './citationCounts'
import { refreshCitationCounts } from './citationRefresh'
import { dataDir } from './store'
import {
  CITATION_REFRESH_LANES,
  CITATION_REFRESH_MAX_DOCUMENTS
} from '../../shared/citationRefreshPlan'
import { CITATION_COUNT_SOURCES } from '../../shared/types'

/**
 * The command-line twin of one 更多 press.
 *
 * `--citation-refresh` exists so the local table can be filled without
 * opening the window, and so a run can be left in a terminal. It enters
 * through the very same `refreshCitationCounts` the IPC channel calls, so the
 * papers, the missing-source rule, the lane count, the timeouts, the writes
 * and the meaning of a stop cannot drift between the two. Only the sinks
 * differ: the window gets a bounded progress stream and a stop button, this
 * one gets a bounded log.
 *
 * The table is local by design. Nothing here talks to Mendeley, and the run
 * keeps the ordinary single-instance lock rather than being exempt like the
 * development flags: two processes writing one `citationCounts.json` would
 * not share the read-modify-write queue and could erase each other's rows.
 */
export async function runCitationRefreshCli(): Promise<number> {
  const log = (...a: unknown[]) => console.log('[citation-refresh]', ...a)
  log(
    `one bounded pass: at most ${CITATION_REFRESH_MAX_DOCUMENTS} papers, ` +
    `${CITATION_REFRESH_LANES} lanes, only unanswered source slots`
  )
  let lastDone = -1
  const result = await refreshCitationCounts({
    onProgress: (p) => {
      if (p.total === 0 || p.done === lastDone) return
      lastDone = p.done
      log(`${p.done} / ${p.total} papers, ${p.recorded} source answers recorded`)
    }
  })
  // The result line counts accepted answers, not requests: a refused or
  // rate-limited source leaves its slot missing so the next run can ask again.
  const entries = await loadCitationCounts()
  let answers = 0
  // The read door admits up to 20,000 rows. `Object.values` built one array
  // of all of them, and `filter` built another array per row, just to print
  // two numbers. The other local row tables already count their own keys.
  for (const id of Object.keys(entries)) {
    if (!Object.hasOwn(entries, id)) continue
    const row = entries[id]
    if (!row) continue
    for (const source of CITATION_COUNT_SOURCES) {
      if (row[source]) answers++
    }
  }
  log(
    `result looked up=${result.done} recorded=${result.recorded} ` +
    `failed=${result.failed} stopped=${result.stopped}`
  )
  log(
    `table ${path.join(dataDir(), 'citationCounts.json')}: ` +
    `${Object.keys(entries).length} papers, ${answers} source answers`
  )
  if (result.failed) log('some papers could not be looked up; another pass asks only those slots')
  return result.failed ? 1 : 0
}
