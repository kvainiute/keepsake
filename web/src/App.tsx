import { useCallback, useEffect, useState } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { SpeedInsights } from '@vercel/speed-insights/react'
import Billing from './Billing.tsx'
import Library from './Library.tsx'
import Login from './Login.tsx'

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

  return (
    <main>
      <h1>Keepsake</h1>
      <p className="lead">
        Personal photo albums for everyone who was there. Your photos never leave your laptop.
      </p>

      {auth.state === 'signed-out' && <Login onSignedIn={loadMe} />}
      {auth.state === 'signed-in' && (
        <div className="card login">
          <p>
            Signed in as <strong>{auth.email}</strong>
          </p>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      )}
      {auth.state === 'signed-in' && <Billing />}

      <Library />

      <div className="card">
        <div className="status">
          <span className={`dot ${health.state === 'ok' ? 'ok' : health.state === 'error' ? 'bad' : ''}`} />
          {health.state === 'loading' && 'Checking API…'}
          {health.state === 'ok' && `API ok · region ${health.region} · v${health.version}`}
          {health.state === 'error' && 'API not reachable'}
        </div>
      </div>
      <Analytics />
      <SpeedInsights />
    </main>
  )
}
