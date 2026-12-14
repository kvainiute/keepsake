let mounted = 0
let requestClose: (() => void) | null = null

export const drawerIsOpen = () => mounted > 0

export function registerDrawer(close: () => void): () => void {
  mounted++
  requestClose = close
  return () => {
    mounted--
    if (requestClose === close) requestClose = null
  }
}

// Closes the open drawer with its animation, for callers outside it such as a toggle.
export function animateDrawerClosed() {
  requestClose?.()
}
