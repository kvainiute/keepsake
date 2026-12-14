import { motion, type Variants } from 'motion/react'
import type { ReactNode } from 'react'
import Library from '../Library.tsx'
import Login from '../Login.tsx'
import DropHint from './DropHint.tsx'
import SortingMosaic from './SortingMosaic.tsx'
import './landing.css'

const rise: Variants = {
  hidden: { opacity: 0, y: 18 },
  show: (i: number = 0) => ({
    opacity: 1,
    y: 0,
    transition: { type: 'spring', stiffness: 140, damping: 22, delay: 0.05 + i * 0.08 },
  }),
}

const inView = { initial: 'hidden', whileInView: 'show', viewport: { once: true, amount: 0.3 } } as const

const STAYS = [
  ['Your photos and thumbnails', 'Read from your folder and kept in this browser'],
  ['Faces', 'Found and matched on your device'],
  ['People’s names', 'Only you see who P1 is'],
  ['Search and layout', 'Run in your browser'],
]

const SENT = [
  ['Email address', 'To send your sign-in code'],
  ['Payment reference', 'From Stripe, to unlock an event pass'],
  ['Stand-in labels', 'Like P3 and photo_142, when you plan an album'],
  ['Sign-in IP address', 'Only as a hash, deleted after 24 hours'],
  ['Page visits', 'Anonymous counts and load times, no cookies'],
  ['Demo photos on this page', 'Loaded from Unsplash, which sees your IP address'],
]

function Check() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="10" />
      <path d="M6 10.5l2.6 2.6L14 7.6" />
    </svg>
  )
}

export default function Landing({ onSignedIn, status }: { onSignedIn: () => void; status: ReactNode }) {
  return (
    <div className="landing">
      <nav className="nav">
        <a className="wordmark" href="#top">
          Keepsake
        </a>
        <div className="nav-links">
          <a href="#how">How it works</a>
          <a href="#privacy">Privacy</a>
          <a href="#sign-in" className="nav-signin">
            Sign in
          </a>
        </div>
      </nav>

      <motion.header className="hero" id="top" initial="hidden" animate="show">
        <motion.h1 variants={rise} custom={0}>
          An album for everyone{' '}
          <br />
          who was there.
        </motion.h1>
        <motion.p className="hero-sub" variants={rise} custom={1}>
          Add the photos from a wedding, a birthday or a trip. Keepsake sorts them by person, right in your browser.
        </motion.p>
        <motion.div className="tool" variants={rise} custom={2}>
          <Library Empty={DropHint} />
        </motion.div>
        <motion.ul className="assurances" variants={rise} custom={3}>
          <li>
            <Check /> No account needed to try
          </li>
          <li>
            <Check /> Photos never uploaded
          </li>
          <li>
            <Check /> Hosted in the EU
          </li>
        </motion.ul>
      </motion.header>

      <section className="band" id="how">
        <motion.div className="band-head" {...inView} variants={rise}>
          <h2>Sorted by person, on your device.</h2>
          <p>
            Keepsake finds the faces in your photos and groups them, so each person gets an album of the shots they’re
            in. You put names to them; the names stay with you.
          </p>
        </motion.div>
        <motion.div {...inView} variants={rise} custom={1}>
          <SortingMosaic />
        </motion.div>
      </section>

      <section className="privacy" id="privacy">
        <motion.div className="band-head" {...inView} variants={rise}>
          <h2>Private by design.</h2>
          <p>The server only knows enough to sign you in and take payment. Here is all of it.</p>
        </motion.div>
        <div className="groups">
          <motion.div {...inView} variants={rise} custom={1}>
            <h3 className="group-title">Stays on your device</h3>
            <ul className="group">
              {STAYS.map(([title, detail]) => (
                <li key={title}>
                  <span className="row-icon is-local" aria-hidden="true" />
                  <div>
                    <strong>{title}</strong>
                    <span>{detail}</span>
                  </div>
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div {...inView} variants={rise} custom={2}>
            <h3 className="group-title">Sent to our server</h3>
            <ul className="group">
              {SENT.map(([title, detail]) => (
                <li key={title}>
                  <span className="row-icon is-sent" aria-hidden="true" />
                  <div>
                    <strong>{title}</strong>
                    <span>{detail}</span>
                  </div>
                </li>
              ))}
            </ul>
          </motion.div>
        </div>
      </section>

      <section className="start" id="sign-in">
        <motion.div className="band-head" {...inView} variants={rise}>
          <h2>Ready to make the albums?</h2>
          <p>Sign in with a one-time code by email. An event pass unlocks albums for one event.</p>
        </motion.div>
        <motion.div className="start-card" {...inView} variants={rise} custom={1}>
          <Login onSignedIn={onSignedIn} />
        </motion.div>
      </section>

      <footer className="foot landing-foot">
        <span className="wordmark">Keepsake</span>
        {status}
      </footer>
    </div>
  )
}
