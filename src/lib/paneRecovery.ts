/**
 * The two rules behind PaneBoundary, kept free of React so the Node-only test
 * suite can check them without pulling a .tsx component into tsconfig.node.
 *
 * A render error sets `failed` once. Switching what the pane is showing is
 * already a fresh attempt — opening another paper, changing a tab, leaving a
 * view — so waiting for a button press in that case would be a needless step.
 */
export interface PaneFailureState {
  failed: boolean
}

export const paneFailed = (): PaneFailureState => ({ failed: true })

export function shouldRetryPane(
  previousScope: string,
  scope: string,
  failed: boolean
): boolean {
  return failed && previousScope !== scope
}

/**
 * One namespace per boundary. Two independent regions that both used a bare
 * `scope="details"` would share a name in the logs and, worse, invite a
 * future caller to derive retry keys from the wrong one. An optional key is
 * what makes an unchanged chrome strip keep its failure until somebody
 * presses retry, while a folder tree that just gained a folder gets a
 * fresh attempt for free.
 */
export function paneScope(kind: string, key?: string | number | null): string {
  return key === undefined || key === null || key === '' ? kind : `${kind}:${key}`
}

/** The compact recovery card is for a horizontal strip, not a pane. */
export const CHROME_BOUNDARY_SCOPES = ['toolbar', 'status', 'dialogs'] as const
