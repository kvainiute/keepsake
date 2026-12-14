import { useState, type FormEvent } from 'react'

type Step = 'email' | 'code'

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export default function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function requestCode(e?: FormEvent) {
    e?.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await post('/api/auth/code', { email })
      if (res.status === 202) {
        setStep('code')
        setCode('')
        setMessage(`If ${email.trim()} is a valid address, a 6-digit code is on its way.`)
      } else if (res.status === 422) {
        setError('That doesn’t look like an email address.')
      } else {
        setError('Couldn’t send the code. Please try again in a moment.')
      }
    } catch {
      setError('Couldn’t reach the server.')
    } finally {
      setBusy(false)
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await post('/api/auth/verify', { email, code: code.replace(/\D/g, '') })
      if (res.ok) {
        onSignedIn()
      } else {
        setError('That code is wrong or has expired.')
      }
    } catch {
      setError('Couldn’t reach the server.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card login">
      <h2>Sign in</h2>
      {step === 'email' ? (
        <form onSubmit={requestCode}>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button type="submit" disabled={busy}>
            {busy ? 'Sending…' : 'Email me a code'}
          </button>
        </form>
      ) : (
        <form onSubmit={verify}>
          {message && <p className="hint">{message}</p>}
          <label htmlFor="code">Code</label>
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button type="submit" disabled={busy}>
            {busy ? 'Checking…' : 'Sign in'}
          </button>
          <p className="hint">
            <button type="button" className="link" onClick={() => requestCode()} disabled={busy}>
              Send a new code
            </button>
            {' · '}
            <button type="button" className="link" onClick={() => setStep('email')} disabled={busy}>
              Use another email
            </button>
          </p>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
