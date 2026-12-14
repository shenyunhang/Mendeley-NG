/**
 * The tooltip on "and N more papers" in the full-text panel.
 *
 * `FtStatus.skipped` is a bounded sample, not the whole list: the index
 * keeps at most thirty names while `skippedTotal` counts every paper that
 * could not be read. The old tooltip joined the sample's names and stopped,
 * so a run that skipped five thousand papers appeared to name all of them.
 * It was also rebuilt on every 300ms index-progress message, because the
 * join sat in the JSX attribute of a status line.
 *
 * The suffix is a whole dictionary key so an English interface says "and N
 * more papers" too; the paper names are the reader's data and are never
 * translated. The translator is injected to keep this a pure rule.
 *
 * Pure: no Electron, no filesystem, no clock, no React.
 */

export type SkipTitleTranslator = (
  text: string,
  vars?: Record<string, string | number>
) => string

export function skipNamesTitle(
  names: readonly string[],
  total: number,
  t: SkipTitleTranslator
): string {
  const joined = names.join('、')
  const hidden = Math.max(0, (Number.isFinite(total) ? Math.floor(total) : 0) - names.length)
  if (hidden === 0) return joined
  return `${joined} · ${t('等 {n} 篇', { n: hidden })}`
}

/** One chip's visible text and its tooltip are the same sentence. Computing
 *  it twice per chip, on every 300ms index-progress message, translated the
 *  fixed reason phrase twice for a value that only changes with the name,
 *  the reason and the language. The file name is reader data; the reason is
 *  an interface word and goes through the dictionary. */
export function skipReasonLine(
  s: { name: string; why: string },
  t: SkipTitleTranslator
): string {
  return `${s.name} · ${t(s.why)}`
}
