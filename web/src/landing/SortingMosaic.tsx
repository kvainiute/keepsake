import { LayoutGroup, motion, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

const PHOTOS = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  src: `/demo/wedding-${String(i + 1).padStart(2, '0')}.webp`,
}))

const PEOPLE = [
  { face: '/demo/face-1.webp', photos: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { face: '/demo/face-2.webp', photos: [4, 5, 6, 7, 8, 9, 10] },
]

const SPRING = { type: 'spring', stiffness: 260, damping: 30 } as const

function Tile({ id, src, layoutId }: { id: number; src: string; layoutId: string }) {
  return (
    <motion.div
      layoutId={layoutId}
      transition={SPRING}
      initial={layoutId.endsWith('-copy') ? { opacity: 0, scale: 0.9 } : false}
      animate={{ opacity: 1, scale: 1 }}
      className="mosaic-tile"
    >
      <img src={src} alt="" loading="lazy" data-photo={id} />
    </motion.div>
  )
}

export default function SortingMosaic() {
  const [mode, setMode] = useState<'all' | 'people'>('all')
  const [auto, setAuto] = useState(true)
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.4 })
  const reduced = useReducedMotion()

  useEffect(() => {
    if (!auto || !inView || reduced) return
    const timer = window.setInterval(() => setMode((m) => (m === 'all' ? 'people' : 'all')), 3200)
    return () => window.clearInterval(timer)
  }, [auto, inView, reduced])

  function pick(next: 'all' | 'people') {
    setAuto(false)
    setMode(next)
  }

  const placed = new Set<number>()

  return (
    <div className="mosaic" ref={ref}>
      <div className="segmented" role="tablist" aria-label="Demo view">
        {(['all', 'people'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className={mode === m ? 'is-on' : ''}
            onClick={() => pick(m)}
          >
            {mode === m && <motion.span layoutId="segment" className="segment-thumb" transition={SPRING} />}
            <span>{m === 'all' ? 'All photos' : 'By person'}</span>
          </button>
        ))}
      </div>

      <div className="mosaic-window" aria-hidden="true">
        <LayoutGroup>
          {mode === 'all' ? (
            <div className="mosaic-grid">
              {PHOTOS.map((p) => (
                <Tile key={p.id} id={p.id} src={p.src} layoutId={`tile-${p.id}`} />
              ))}
            </div>
          ) : (
            <div className="mosaic-people">
              {PEOPLE.map((person, i) => (
                <div key={person.face} className="mosaic-row">
                  <motion.div
                    className="person"
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.15 + i * 0.08 }}
                  >
                    <img className="person-face" src={person.face} alt="" />
                    <span className="person-count">{person.photos.length} photos</span>
                  </motion.div>
                  <div className="mosaic-strip">
                    {person.photos.map((id) => {
                      const first = !placed.has(id)
                      placed.add(id)
                      const layoutId = first ? `tile-${id}` : `tile-${id}-copy`
                      return <Tile key={layoutId} id={id} src={PHOTOS[id - 1].src} layoutId={layoutId} />
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </LayoutGroup>
      </div>
      <p className="mosaic-credit">
        Sample photos by{' '}
        <a href="https://unsplash.com/@jakobowens1" target="_blank" rel="noreferrer">
          Jakob Owens
        </a>{' '}
        on Unsplash
      </p>
    </div>
  )
}
