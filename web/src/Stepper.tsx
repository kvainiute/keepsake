import type { CSSProperties } from 'react'

export type StepView = { id: string; label: string; detail: string; reachable: boolean }

type Props = { steps: StepView[]; current: string; progress: number; busy: boolean; onSelect: (id: string) => void }

// `progress` is 0..1 within the current step, so the track can creep forward during a scan.
export default function Stepper({ steps, current, progress, busy, onSelect }: Props) {
  const at = Math.max(0, steps.findIndex((s) => s.id === current))
  const fill = Math.min(1, (at + progress) / (steps.length - 1))
  return (
    <nav className="stepper" aria-label="Progress">
      <ol style={{ '--track': fill, '--steps': steps.length } as CSSProperties}>
        {steps.map((s, i) => {
          const state = i < at ? 'done' : i === at ? 'current' : 'upcoming'
          const body = (
            <>
              <span className="step-dot" aria-hidden="true">
                {state === 'done' ? (
                  <svg viewBox="0 0 16 16" width="12" height="12">
                    <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : (
                  i + 1
                )}
              </span>
              <span className="step-label">{s.label}</span>
              <span className="step-detail">{s.detail}</span>
            </>
          )
          return (
            <li key={s.id} className={`step is-${state}${state === 'current' && busy ? ' is-busy' : ''}`} aria-current={state === 'current' ? 'step' : undefined}>
              {state !== 'current' && s.reachable ? (
                <button type="button" onClick={() => onSelect(s.id)}>
                  {body}
                </button>
              ) : (
                <div>{body}</div>
              )}
            </li>
          )
        })}
      </ol>
      <p className="stepper-caption" aria-hidden="true">
        Step {at + 1} of {steps.length} · <strong>{steps[at]?.label}</strong> · {steps[at]?.detail}
      </p>
    </nav>
  )
}
