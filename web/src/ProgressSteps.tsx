import { clamp, overallFraction, type ProgressStep, type StepPosition } from './progressSteps.ts'

type Props = { steps: ProgressStep[]; position: StepPosition; note?: string }

export default function ProgressSteps({ steps, position, note }: Props) {
  const at = steps.findIndex((s) => s.id === position.current)
  const percent = Math.floor(overallFraction(steps, position) * 100)
  const label = steps[at]?.label ?? ''
  return (
    <div className="progress-steps">
      <p className="progress-steps-head">
        <strong>{label}…</strong>
        <span className="progress-steps-percent">{percent}%</span>
      </p>
      <div className="progress-steps-bar" role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        {steps.map((s, i) => {
          const fill = i < at ? 1 : i === at ? clamp(position.fraction) : 0
          return (
            <span key={s.id} className={`progress-steps-segment${i === at && fill === 0 ? ' is-waiting' : ''}`} style={{ flexGrow: s.weight }}>
              <span className="progress-steps-fill" style={{ width: `${fill * 100}%` }} />
            </span>
          )
        })}
      </div>
      {steps.length > 1 && (
        <ol className="progress-steps-labels">
          {steps.map((s, i) => (
            <li key={s.id} className={i < at ? 'is-done' : i === at ? 'is-current' : undefined} style={{ flexGrow: s.weight }}>
              {s.label}
            </li>
          ))}
        </ol>
      )}
      {note && <p className="hint progress-steps-note">{note}</p>}
    </div>
  )
}
