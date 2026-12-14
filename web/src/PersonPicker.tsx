import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

export type PickerOption = { id: string; name: string; detail?: string; avatar?: ReactNode }

type Props = {
  label: string
  options: PickerOption[]
  onPick: (id: string) => void
  // Pinned above the list and never filtered out, e.g. "New person".
  action?: { id: string; label: string }
  compact?: boolean
}

const WIDTH = 260
const MAX_HEIGHT = 320

export default function PersonPicker({ label, options, onPick, action, compact = false }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 })
  const trigger = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const searchable = options.length > 6
  const listId = useId()

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = q ? options.filter((o) => o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q)) : options
    return action ? [{ id: action.id, name: action.label }, ...matches] : matches
  }, [options, query, action])

  useLayoutEffect(() => {
    if (!open || !trigger.current) return
    const r = trigger.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8))
    const below = window.innerHeight - r.bottom
    setPlace(below >= Math.min(MAX_HEIGHT, 200) || below > r.top ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 })
  }, [open])

  useEffect(() => {
    if (open && !searchable) list.current?.focus()
  }, [open, searchable])

  useEffect(() => {
    list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e.type === 'scroll' && popover.current?.contains(e.target as Node)) return
      if (e.type === 'pointerdown' && (popover.current?.contains(e.target as Node) || trigger.current?.contains(e.target as Node))) return
      setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  function toggle() {
    setQuery('')
    setActive(0)
    setOpen((o) => !o)
  }

  function pick(id: string) {
    setOpen(false)
    trigger.current?.focus()
    onPick(id)
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((a) => (a + step + shown.length) % Math.max(shown.length, 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (shown[active]) pick(shown[active].id)
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`picker-trigger${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggle}
      >
        {label}
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div ref={popover} className="picker" style={{ ...place, width: WIDTH }} onKeyDown={onKeyDown}>
          {searchable && (
            <input
              className="picker-search"
              type="search"
              placeholder="Search people"
              aria-label="Search people"
              aria-controls={listId}
              aria-activedescendant={shown[active] ? `${listId}-${shown[active].id}` : undefined}
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActive(0)
              }}
            />
          )}
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-label={label}
            aria-activedescendant={shown[active] ? `${listId}-${shown[active].id}` : undefined}
            className="picker-list"
            tabIndex={-1}
          >
            {shown.length === 0 && <li className="picker-empty">Nobody matches “{query}”</li>}
            {shown.map((o, i) => (
              <li
                key={o.id}
                id={`${listId}-${o.id}`}
                role="option"
                aria-selected={i === active}
                className={`picker-option${i === active ? ' is-active' : ''}${action && o.id === action.id ? ' is-action' : ''}`}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(o.id)}
              >
                <span className="picker-avatar">{action && o.id === action.id ? '+' : 'avatar' in o ? o.avatar : null}</span>
                <span className="picker-name">{o.name}</span>
                {'detail' in o && o.detail && <span className="picker-detail">{o.detail}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
