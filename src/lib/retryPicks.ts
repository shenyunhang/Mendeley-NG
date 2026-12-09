/**
 * A retry in "Add by identifier" replaces the candidates of ONE pasted line.
 *
 * The checkbox keys are `${queryIndex}:${candidateIndex}`, so they name a
 * position in the result list rather than a paper. Re-resolving a line has to
 * keep every other line's position and selection intact, drop only the picks
 * that belonged to the replaced line, and preselect the same best candidate
 * the original resolve would have picked. Doing this with a plain
 * `setPicked(picks)` either cleared the whole selection or left a key pointing
 * at a candidate that no longer exists.
 *
 * Pure so the rules can be checked without mounting the pane; no React, IPC
 * or translator here.
 */
export function replacePickedForQuery(
  picked: readonly string[],
  queryIndex: number,
  candidateIndex: number
): string[] {
  const prefix = `${queryIndex}:`
  const kept = picked.filter((k) => !k.startsWith(prefix))
  return candidateIndex >= 0 ? [...kept, `${queryIndex}:${candidateIndex}`] : kept
}
