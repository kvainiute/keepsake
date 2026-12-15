import { useCallback, useEffect, useState } from 'react'

type Kind = 'event_pass' | 'ai_credits'

type Entitlement = { id: string; kind: Kind; quantity: number; created_at: string }

type Entitlements = { state: 'loading' } | { state: 'ok'; rows: Entitlement[] } | { state: 'error' }

const POLL_INTERVAL_MS = 2000
const POLL_ATTEMPTS = 10
const CHECKOUT_KIND_KEY = 'keepsake.checkoutKind'

async function fetchEntitlements(): Promise<Entitlement[]> {
  const res = await fetch('/api/me/entitlements')
  if (!res.ok) throw new Error(String(res.status))
  return res.json()
}

function readCheckoutParam(): string | null {
  return new URL(window.location.href).searchParams.get('checkout')
}

function readCheckoutKind(): Kind {
  return sessionStorage.getItem(CHECKOUT_KIND_KEY) === 'ai_credits' ? 'ai_credits' : 'event_pass'
}

function creditsLeft(rows: Entitlement[]): number {
  return rows.filter((row) => row.kind === 'ai_credits').reduce((sum, row) => sum + row.quantity, 0)
}

function isGranted(rows: Entitlement[], kind: Kind): boolean {
  return kind === 'ai_credits' ? creditsLeft(rows) > 0 : rows.some((row) => row.kind === 'event_pass')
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
  const [checkoutKind] = useState(readCheckoutKind)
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
      if (rows && isGranted(rows, checkoutKind)) return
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
  }, [load, checkout, checkoutKind])

  async function buy(kind: Kind) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      })
      if (!res.ok) throw new Error(String(res.status))
      const { url } = await res.json()
      sessionStorage.setItem(CHECKOUT_KIND_KEY, kind)
      window.location.assign(url)
    } catch {
      setError('Couldn’t start checkout. Please try again in a moment.')
      setBusy(false)
    }
  }

  const hasEventPass =
    entitlements.state === 'ok' && entitlements.rows.some((row) => row.kind === 'event_pass')
  const credits = entitlements.state === 'ok' ? creditsLeft(entitlements.rows) : 0
  const confirming = (kind: Kind) =>
    checkout === 'success' &&
    checkoutKind === kind &&
    entitlements.state === 'ok' &&
    !isGranted(entitlements.rows, kind)
  const confirmingHint = slow ? (
    <p className="hint">Your payment is still being confirmed. Refresh this page in a minute.</p>
  ) : (
    <p className="hint">Confirming your payment…</p>
  )

  return (
    <div className="card login">
      <h2>Event pass</h2>
      {entitlements.state === 'loading' && <p className="hint">Checking your purchases…</p>}
      {entitlements.state === 'error' && <p className="error">Couldn’t load your purchases.</p>}
      {hasEventPass && <p>Your event pass is active.</p>}
      {checkout === 'cancel' && <p className="hint">Checkout cancelled. You haven’t been charged.</p>}
      {entitlements.state === 'ok' && !hasEventPass && (
        confirming('event_pass') ? (
          confirmingHint
        ) : (
          <>
            <p>Unlock albums for one event.</p>
            <button type="button" onClick={() => buy('event_pass')} disabled={busy}>
              {busy ? 'Opening checkout…' : 'Buy event pass'}
            </button>
          </>
        )
      )}
      {entitlements.state === 'ok' && (
        <>
          <h2>AI credits</h2>
          {confirming('ai_credits') ? (
            confirmingHint
          ) : (
            <>
              <p>
                {credits === 1 ? '1 album plan left.' : `${credits} album plans left.`} Each credit plans one
                album with the assistant.
              </p>
              <button type="button" onClick={() => buy('ai_credits')} disabled={busy}>
                {busy ? 'Opening checkout…' : 'Buy AI credits'}
              </button>
            </>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
