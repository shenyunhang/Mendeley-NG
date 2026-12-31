import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { isClaimedFocus } from '../src/lib/keyboardScope'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8').replace(/\r\n/g, '\n')

/**
 * A container with `role="button"` makes its descendants presentational to
 * assistive technology. Four list rows used to hide their own action buttons
 * this way. The bin was split first; these three finish the same change.
 */
describe('the three rows that still hid their own buttons', () => {
  const cases = [
    {
      name: 'a saved view in the column picker',
      file: 'src/components/ColumnPicker.tsx',
      css: 'src/styles/overlays.css',
      open: 'className="ol-row-open"',
      chrome: '.col-views .ol-row-open {',
      focus: '.col-views .ol-row:focus-within'
    },
    {
      name: 'an entry in a duplicate group',
      file: 'src/components/DupesView.tsx',
      css: 'src/styles/tree-actions.css',
      open: 'className="trash-row-open"',
      chrome: '.trash-row-open {',
      focus: '.dupe-group .trash-row:focus-within'
    },
    {
      name: 'a highlight in the notes list',
      file: 'src/components/NotesView.tsx',
      css: 'src/styles/overlays.css',
      open: 'className="notes-row-open"',
      chrome: '.notes-row-open {',
      focus: '.notes-row:focus-within'
    }
  ]

  for (const c of cases) {
    it(`${c.name} has a native open button and reachable actions`, () => {
      const src = read(c.file)
      expect(src).not.toContain('role="button"')
      expect(src).toContain(c.open)
      expect(src).toContain("type=\"button\"")
      // The container still answers a mouse click (the smoke run presses
      // the row), so the button must not send the same gesture twice.
      expect(src).toContain('e.stopPropagation()')
      const css = read(c.css)
      expect(css).toContain(c.chrome)
      expect(css).toContain(c.focus)
      // A flat row button still gets the shared focus ring and the 26px
      // hit-area floor used by every dense pane action.
      expect(css.slice(css.indexOf(c.chrome))).toContain('min-height: 26px')
    })
  }

  it('a native open button still owns its keys against the window shortcuts', () => {
    // Replacing `role="button"` with a real button must not reopen the old
    // bug where a focused row answered Enter and the window answered it
    // again with a stale selection.
    expect(isClaimedFocus({ tagName: 'BUTTON', closest: () => null })).toBe(true)
    expect(isClaimedFocus({ tagName: 'BUTTON' })).toBe(true)
    expect(isClaimedFocus({ tagName: 'SPAN', closest: () => null })).toBe(false)
    expect(read('src/lib/hooks/useWindowShortcuts.ts')).toContain('const claimed = isClaimedFocus(e.target)')
  })

  it('no row container is still an ARIA button host with nested buttons', () => {
    // DetailsPanel's candidate row and the reader's highlight rectangles are
    // genuine single-action role="button" surfaces with no nested controls.
    // SearchResults' virtual card is an option in a listbox instead.
    for (const file of [
      'src/components/ColumnPicker.tsx',
      'src/components/DupesView.tsx',
      'src/components/NotesView.tsx',
      'src/components/TrashView.tsx'
    ]) {
      expect(read(file), file).not.toContain('role="button"')
    }
  })
})
