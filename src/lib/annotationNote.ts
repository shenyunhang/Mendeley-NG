/**
 * What the note box shows for the annotation that is selected now.
 *
 * The box used to hold a bare string that only two of the paths changing the
 * selection remembered to reset. Drawing a new highlight selects it without
 * touching that string, so the reader saw paper A's note in a box that would,
 * on Enter or blur, write it onto highlight B. Deriving the shown text from
 * the selection makes every setter correct at once: an untyped edit belongs
 * to the annotation it was typed against and to no other.
 */
interface NoteSelection {
  id: string
  note?: string | null
}

export interface NoteDraft {
  id: string
  text: string
}

export function noteForSelection(
  selected: NoteSelection | null,
  draft: NoteDraft | null
): string {
  if (!selected) return ''
  if (draft?.id === selected.id) return draft.text
  return selected.note ?? ''
}

/**
 * The write owed to a draft that is about to lose its box.
 *
 * The note input only exists while a highlight is selected. React unmounting
 * an input does not fire focusout, so typing a note and then pressing Escape,
 * clicking another highlight or closing the reader deleted the text with no
 * feedback at all. The draft carries its own annotation id for the same
 * reason the shown value does: a selection that has already moved on must
 * not be guessed at, the text belongs to the id it was typed against.
 *
 * `dirty` is cleared by Enter and blur, so an input that was already
 * committed does not write a second time when the box goes away. A draft
 * equal to the saved note is not a change worth putting in the write queue.
 */
export function pendingNoteFlush(
  draft: NoteDraft | null,
  selection: NoteSelection | null,
  dirty: boolean
): NoteDraft | null {
  if (!dirty || !draft) return null
  const saved = selection?.id === draft.id ? selection.note ?? '' : undefined
  return saved === draft.text ? null : { id: draft.id, text: draft.text }
}
