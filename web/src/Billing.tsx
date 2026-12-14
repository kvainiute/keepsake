import { useCallback, useEffect, useState } from 'react'

type Entitlement = { id: string; kind: 'event_pass' | 'ai_credits'; quantity: number; created_at: string }

type Entitlements = { state: 'loading' } | { state: 'ok'; rows: Entitlement[] } | { state: 'error' }

const POLL_INTERVAL_MS = 2000
const POLL_ATTEMPTS = 10

async function fetchEntitlements(): Promise<Entitlement[]> {
  const res = await fetch('/api/me/entitlements')
  if (!res.ok) throw new Error(String(res.status))
  return res.json()
}

function readCheckoutParam(): string | null {
  return new URL(window.location.href).searchParams.get('checkout')
}

function clearCheckoutParam() {
  const url = new URL(window.location.href)
  if (!url.searchParams.has('checkout')) return
  url.searchParams.delete('checkout')
  window.history.replaceState(null, '', url)
}

export default function Billing() {
  const [entitlements, setEntitlements] = useState<Entitlements>({ state: 'loading' })
  const [checkout] = useState(readCheckoutParam)
  const [slow, setSlow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const rows = await fetchEntitlements()
      setEntitlements({ state: 'ok', rows })
      return rows
    } catch {
      setEntitlements({ state: 'error' })
      return null
    }
  }, [])

  useEffect(() => {
    clearCheckoutParam()
    let cancelled = false
    let timer: number | undefined

    async function poll(attempt: number) {
      const rows = await load()
      if (cancelled || checkout !== 'success') return
      if (rows?.some((row) => row.kind === 'event_pass')) return
      if (attempt >= POLL_ATTEMPTS) {
        setSlow(true)
        return
      }
      timer = window.setTimeout(() => poll(attempt + 1), POLL_INTERVAL_MS)
    }

    poll(1)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [load, checkout])

  async function buy() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'event_pass' }),
      })
      if (!res.ok) throw new Error(String(res.status))
      const { url } = await res.json()
      window.location.assign(url)
    } catch {
      setError('Couldn’t start checkout. Please try again in a moment.')
      setBusy(false)
    }
  }

  const hasEventPass =
    entitlements.state === 'ok' && entitlements.rows.some((row) => row.kind === 'event_pass')

  return (
    <div className="card login">
      <h2>Event pass</h2>
      {entitlements.state === 'loading' && <p className="hint">Checking your purchases…</p>}
      {entitlements.state === 'error' && <p className="error">Couldn’t load your purchases.</p>}
      {hasEventPass && <p>Your event pass is active.</p>}
      {entitlements.state === 'ok' && !hasEventPass && (
        <>
          {checkout === 'success' && slow ? (
            <p className="hint">Your payment is still being confirmed. Refresh this page in a minute.</p>
          ) : checkout === 'success' ? (
            <p className="hint">Confirming your payment…</p>
          ) : (
            <>
              {checkout === 'cancel' && <p className="hint">Checkout cancelled. You haven’t been charged.</p>}
              <p>Unlock albums for one event.</p>
              <button type="button" onClick={buy} disabled={busy}>
                {busy ? 'Opening checkout…' : 'Buy event pass'}
              </button>
            </>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
