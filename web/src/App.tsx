import { useCallback, useEffect, useState } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { SpeedInsights } from '@vercel/speed-insights/react'
import Billing from './Billing.tsx'
import DropHint from './landing/DropHint.tsx'
import Landing from './landing/Landing.tsx'
import Library from './Library.tsx'

type Health =
  | { state: 'loading' }
  | { state: 'ok'; region: string; version: string }
  | { state: 'error' }

type Auth = { state: 'loading' } | { state: 'signed-out' } | { state: 'signed-in'; email: string }

export default function App() {
  const [health, setHealth] = useState<Health>({ state: 'loading' })
  const [auth, setAuth] = useState<Auth>({ state: 'loading' })

  const loadMe = useCallback(() => {
    fetch('/api/auth/me')
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((data) => setAuth({ state: 'signed-in', email: data.email }))
      .catch(() => setAuth({ state: 'signed-out' }))
  }, [])

  useEffect(loadMe, [loadMe])

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' })
    setAuth({ state: 'signed-out' })
  }

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((data) => setHealth({ state: 'ok', region: data.region, version: data.version }))
      .catch(() => setHealth({ state: 'error' }))
  }, [])

  const status = (
    <div className="status">
      <span className={`dot ${health.state === 'ok' ? 'ok' : health.state === 'error' ? 'bad' : ''}`} />
      {health.state === 'loading' && 'Checking API…'}
      {health.state === 'ok' && `API ok · region ${health.region} · v${health.version}`}
      {health.state === 'error' && 'API not reachable'}
    </div>
  )

  return (
    <>
      {auth.state === 'signed-out' && <Landing onSignedIn={loadMe} status={status} />}
      {auth.state === 'signed-in' && (
        <main className="shell">
          <header className="shell-bar">
            <span className="wordmark">Keepsake</span>
            <div className="shell-user">
              <span className="hint">{auth.email}</span>
              <button type="button" className="ghost" onClick={signOut}>
                Sign out
              </button>
            </div>
          </header>
          <div className="shell-head">
            <p className="eyebrow">Processed on this device</p>
            <h1 className="display">Your library</h1>
          </div>
          <div className="shell-stack">
            <Library Empty={DropHint} />
            <Billing />
          </div>
          <footer className="foot">{status}</footer>
        </main>
      )}
      <Analytics />
      <SpeedInsights />
    </>
  )
}
