import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

export type DropdownOption = { id: string; name: string; detail?: string }

type Props = {
  label: string
  options: DropdownOption[]
  onPick: (id: string) => void
  // Without a value it is a menu of actions and the trigger shows `trigger`.
  value?: string
  trigger?: ReactNode
  variant?: 'field' | 'chip' | 'button'
  width?: number
}

const MAX_HEIGHT = 320

export default function Dropdown({ label, options, onPick, value, trigger, variant = 'field', width = 220 }: Props) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 })
  const button = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()
  const selected = options.find((o) => o.id === value)

  useLayoutEffect(() => {
    if (!open || !button.current) return
    const r = button.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
    const below = window.innerHeight - r.bottom
    setPlace(below >= Math.min(MAX_HEIGHT, 200) || below > r.top ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 })
  }, [open, width])

  useEffect(() => {
    if (open) list.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e.type === 'scroll' && popover.current?.contains(e.target as Node)) return
      if (e.type === 'pointerdown' && (popover.current?.contains(e.target as Node) || button.current?.contains(e.target as Node))) return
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
    setActive(Math.max(0, options.findIndex((o) => o.id === value)))
    setOpen((o) => !o)
  }

  function pick(id: string) {
    setOpen(false)
    button.current?.focus()
    onPick(id)
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((a) => (a + step + options.length) % Math.max(options.length, 1))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (options[active]) pick(options[active].id)
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.stopPropagation()
      setOpen(false)
      button.current?.focus()
    }
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`dropdown-trigger is-${variant}${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={trigger || selected ? label : undefined}
        onClick={toggle}
      >
        <span>{trigger ?? selected?.name ?? label}</span>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div ref={popover} className="picker dropdown" style={{ ...place, width }} onKeyDown={onKeyDown}>
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-label={label}
            aria-activedescendant={options[active] ? `${listId}-${options[active].id}` : undefined}
            className="picker-list"
            tabIndex={-1}
          >
            {options.map((o, i) => (
              <li
                key={o.id}
                id={`${listId}-${o.id}`}
                role="option"
                aria-selected={o.id === value}
                className={`picker-option${i === active ? ' is-active' : ''}`}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(o.id)}
              >
                {value !== undefined && (
                  <span className="dropdown-check" aria-hidden="true">
                    {o.id === value ? '✓' : ''}
                  </span>
                )}
                <span className="picker-name">{o.name}</span>
                {o.detail && <span className="picker-detail">{o.detail}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
