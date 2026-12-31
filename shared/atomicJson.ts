import fs from 'node:fs'

/** Write JSON to a temp file beside the destination and rename it into place,
 *  so a process killed mid-write leaves the previous complete file intact.
 *  `space` mirrors JSON.stringify's indent: the config stays hand-editable,
 *  the compact tables stay compact. */
export function atomicWriteJson(
  file: string,
  value: unknown,
  space?: number | string,
  checkText?: (text: string) => void
) {
  const text = JSON.stringify(value, null, space)
  checkText?.(text)
  const tmp = file + '.tmp'
  try {
    fs.writeFileSync(tmp, text, 'utf-8')
    fs.renameSync(tmp, file)
  } catch (error) {
    // The async queue owns this arm already (`jsonWriteQueue.ts`): a busy
    // destination on Windows, a full disk or a failed rename leaves a whole
    // half-written table at `<file>.tmp`. This is the synchronous half of
    // the same tmp-then-rename contract, so it must not leave it either.
    try { fs.unlinkSync(tmp) } catch { /* tmp already gone */ }
    throw error
  }
}
