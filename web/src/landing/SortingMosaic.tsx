import { LayoutGroup, motion, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

const UNSPLASH = 'https://images.unsplash.com/'
const REFERRAL = '?utm_source=keepsake&utm_medium=referral'

function crop(photo: string, size: number, x: number, y: number, zoom = 1) {
  return `${UNSPLASH}${photo}?auto=format&fit=crop&w=${size}&h=${size}&q=70&crop=focalpoint&fp-x=${x}&fp-y=${y}&fp-z=${zoom}`
}

const PHOTOS = (
  [
    ['photo-1606216769898-c88daccaa479', 0.5, 0.39],
    ['photo-1606216769783-a7dbe227a17f', 0.5, 0.38],
    ['photo-1606216769800-e3532cf98bbe', 0.5, 0.48],
    ['photo-1606490194859-07c18c9f0968', 0.5, 0.52],
    ['photo-1606216794074-735e91aa2c92', 0.5, 0.59],
    ['photo-1606217239566-1c893c2e110e', 0.67, 0.5],
    ['photo-1606216836537-eea72a939072', 0.5, 0.44],
    ['photo-1606216794050-6ff7db8cb43d', 0.5, 0.48],
    ['photo-1606216794079-73f85bbd57d5', 0.5, 0.52],
    ['photo-1606217239557-1ab0b42f7703', 0.61, 0.5],
    ['photo-1606490208247-b65be3d94cd1', 0.5, 0.52],
    ['photo-1606216836549-f60d04e4a20b', 0.5, 0.56],
  ] as const
).map(([photo, x, y], i) => ({ id: i + 1, src: crop(photo, 300, x, y) }))

const PEOPLE = [
  {
    face: crop('photo-1606216769783-a7dbe227a17f', 96, 0.433, 0.296, 3),
    photos: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  },
  {
    face: crop('photo-1606217239566-1c893c2e110e', 96, 0.522, 0.395, 4),
    photos: [4, 5, 6, 7, 8, 9, 10],
  },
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
      <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" data-photo={id} />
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
                    className="mosaic-person"
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.15 + i * 0.08 }}
                  >
                    <img className="mosaic-person-face" src={person.face} alt="" referrerPolicy="no-referrer" />
                    <span className="mosaic-person-count">{person.photos.length} photos</span>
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
        <a href={`https://unsplash.com/@jakobowens1${REFERRAL}`} target="_blank" rel="noreferrer">
          Jakob Owens
        </a>{' '}
        on{' '}
        <a href={`https://unsplash.com/${REFERRAL}`} target="_blank" rel="noreferrer">
          Unsplash
        </a>
      </p>
    </div>
  )
}
