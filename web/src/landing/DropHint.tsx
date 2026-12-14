import './landing.css'

export default function DropHint({ choose }: { choose: () => void }) {
  return (
    <div className="drop-hint">
      <svg className="drop-icon" viewBox="0 0 64 56" aria-hidden="true">
        <rect x="4" y="12" width="40" height="34" rx="5" transform="rotate(-8 24 29)" />
        <rect x="18" y="6" width="42" height="36" rx="5" />
        <circle cx="31" cy="17" r="4" />
        <path d="M22 38l10-11 7 7 6-5 11 9" />
      </svg>
      <p className="drop-title">Drop a folder of photos here</p>
      <p className="drop-or">or</p>
      <button type="button" className="drop-button" onClick={choose}>
        Choose a folder
      </button>
      <p className="drop-note">Photos are read on this device. Nothing is uploaded.</p>
    </div>
  )
}
