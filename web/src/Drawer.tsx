import { type ReactNode, useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { drawerIsOpen, registerDrawer } from './drawerControl.ts'

const LEAVE_MS = 200

type Props = { title: string; detail?: ReactNode; onClose: () => void; children: ReactNode }

export default function Drawer({ title, detail, onClose, children }: Props) {
  // A drawer that replaces another one swaps in place instead of sliding in again.
  const [entering] = useState(() => !drawerIsOpen())
  const [leaving, setLeaving] = useState(false)
  const close = useCallback(() => setLeaving(true), [])

  useLayoutEffect(() => registerDrawer(close), [close])

  useEffect(() => {
    if (!leaving) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = setTimeout(onClose, still ? 0 : LEAVE_MS)
    return () => clearTimeout(timer)
  }, [leaving, onClose])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const motion = leaving ? ' is-leaving' : entering ? ' is-entering' : ''
  return (
    <>
      <div className={`drawer-scrim${motion}`} onClick={close} aria-hidden="true" />
      <aside className={`side-drawer${motion}`} aria-label={title}>
        <header className="drawer-head">
          <div className="drawer-title">
            <h3>{title}</h3>
            {detail && <span className="hint">{detail}</span>}
          </div>
          <button type="button" className="drawer-close" onClick={close} aria-label="Close" title="Close (Esc)">
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        {children}
      </aside>
    </>
  )
}
