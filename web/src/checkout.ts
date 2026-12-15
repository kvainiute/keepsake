export type Kind = 'event_pass' | 'ai_credits'

export const CHECKOUT_KIND_KEY = 'keepsake.checkoutKind'

// Leaves the page for Stripe Checkout; throws if the session could not be created.
export async function startCheckout(kind: Kind): Promise<void> {
  const res = await fetch('/api/billing/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind }),
  })
  if (!res.ok) throw new Error(String(res.status))
  const { url } = await res.json()
  sessionStorage.setItem(CHECKOUT_KIND_KEY, kind)
  window.location.assign(url)
}
