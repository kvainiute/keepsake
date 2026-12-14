import type { ReactNode } from 'react'

type Props = { title: ReactNode; detail?: ReactNode; children: ReactNode }

export default function ActionBar({ title, detail, children }: Props) {
  return (
    <div className="action-bar">
      <p className="action-bar-text">
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
      </p>
      <div className="action-bar-buttons">{children}</div>
    </div>
  )
}
