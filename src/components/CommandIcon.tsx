const paths = {
  read: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1Zm0 0v14',
  sync: 'M3 10a9 9 0 0 1 15-5l3 3m0-5v5h-5M21 14a9 9 0 0 1-15 5l-3-3m0 5v-5h5',
  import: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  export: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
  cite: 'M4 17h6v-6H5q0-4 5-5M4 17v-6m10 6h6v-6h-5q0-4 5-5m-6 11v-6',
  filter: 'M3 5h18l-7 8v6l-4 2v-8Z',
  sort: 'M7 4v16m-4-4 4 4 4-4M13 5h8m-8 5h6m-6 5h4',
  columns: 'M3 4h18v16H3Zm6 0v16M15 4v16',
  settings: 'M3 7h3m5 0h10M3 17h10m5 0h3M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m7 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  more: 'M4 12h1m6.5 0h1m6.5 0h1',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  list: 'M4 5h16M4 9h10M4 15h16M4 19h10',
  table: 'M3 4h18v16H3Zm0 5h18M3 14h18M9 4v16',
  folder: 'M3 5h7l2 2h9v12H3ZM3 10h18'
}

export type CommandName = keyof typeof paths

/** Decorative only. The button keeps its translated name even in icon-only layouts. */
export function CommandIcon({ name }: { name: CommandName }) {
  return (
    <svg className="command-icon" viewBox="0 0 24 24" width="17" height="17" fill="none"
      stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.7} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  )
}
