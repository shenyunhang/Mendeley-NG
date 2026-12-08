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
