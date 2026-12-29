/**
 * The four sentences a folder row repeats on every paint.
 *
 * A tree row owns a drop hint, the aria-label of its rename input, and the
 * title / aria-label of two small action buttons. Translating them inline
 * meant four to six interpolations per visible row for every keystroke in the
 * folder filter, every drag-over change and every selection change — the
 * folder object is stable across all of those, and the words only change with
 * its name and the interface language.
 *
 * The cache is keyed by the row object and the translator, like the
 * recycle-bin hint, so a rename gets a fresh entry and a language switch
 * cannot leave Chinese words on an English screen.
 *
 * Pure: no React, no DOM, no clock.
 */
import { boundedSkipSampleName } from '../../shared/skipSample'
import type { Folder } from '../../shared/types'
import type { Translator } from './i18n'

export interface FolderRowLabels {
  dropHint: string
  renameLabel: string
  renameTitle: string
  deleteTitle: string
}

export function folderRowLabels(f: Folder, t: Translator): FolderRowLabels {
  const renameTitle = t('重命名')
  const deleteTitle = t('删除文件夹（其中的文献不会被删）')
  // FOLDER_NAME_CAP is MAX_DIALOG_TEXT, the same 500-character room these
  // two sentences now use. The inline rename box writes at that ceiling;
  // a hand-edited folder name should not make the tree's tooltip and the
  // accessible name of its two action buttons longer than the box can hold.
  const name = boundedSkipSampleName(f.name)
  return {
    dropHint: t('{name} · 可以把文献拖到这里', { name }),
    renameLabel: t('给「{name}」改名', { name }),
    // The old row translated each of these twice, once for the tooltip and
    // once for the accessible name. Both are the same sentence.
    renameTitle,
    deleteTitle
  }
}

export interface FolderLabelCache {
  labelsFor(f: Folder, t: Translator): FolderRowLabels
}

export function createFolderLabelCache(): FolderLabelCache {
  const cache = new WeakMap<Folder, { t: Translator; labels: FolderRowLabels }>()
  return {
    labelsFor(f, t) {
      const hit = cache.get(f)
      if (hit && hit.t === t) return hit.labels
      const labels = folderRowLabels(f, t)
      cache.set(f, { t, labels })
      return labels
    }
  }
}
