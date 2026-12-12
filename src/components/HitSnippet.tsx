import { memo } from 'react'
import { hitSnippetParts } from '../lib/snippetMarks'

/** One marked snippet, rendered the same way in the body and references
 *  panes. Plain text stays plain text; only the matched run gets a <mark>,
 *  so the DOM and the text content stay as they were before the two panes
 *  started sharing this rule. */
export default memo(function HitSnippet({
  text,
  query,
  near,
  terms,
  matchOffset,
  matchLength
}: {
  text: string
  query: string
  near?: boolean
  terms?: string[]
  matchOffset?: number
  matchLength?: number
}) {
  return (
    <>
      {hitSnippetParts(text, query, near, terms, matchOffset, matchLength).map((p, i) =>
        p.hit ? <mark key={i}>{p.t}</mark> : p.t
      )}
    </>
  )
})
