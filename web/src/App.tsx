import { useEffect, useState } from 'react'

type Health =
  | { state: 'loading' }
  | { state: 'ok'; region: string; version: string }
  | { state: 'error' }

export default function App() {
  const [health, setHealth] = useState<Health>({ state: 'loading' })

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

      <div className="card">
        <div className="status">
          <span className={`dot ${health.state === 'ok' ? 'ok' : health.state === 'error' ? 'bad' : ''}`} />
          {health.state === 'loading' && 'Checking API…'}
          {health.state === 'ok' && `API ok · region ${health.region} · v${health.version}`}
          {health.state === 'error' && 'API not reachable'}
        </div>
      </div>
    </main>
  )
}
