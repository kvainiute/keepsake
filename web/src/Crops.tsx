import type { Box } from './faces/detect.ts'
import type { PhotoRecord } from './library/storage.ts'

type CropProps = { box: Box; photo?: PhotoRecord; url?: string; width: number; height?: number; label: string; round?: boolean }

// Shows `box` of a thumbnail, padded and scaled to fit width x height, as a CSS background.
export function BoxCrop({ box, photo, url, width, height = width, label, round = false }: CropProps) {
  const className = round ? 'face' : 'crop'
  if (!photo || !url) return <span className={className} style={{ width, height }} />
  const scale = Math.min(width / (box.w * 1.4), height / (box.h * 1.15))
  const left = box.x + box.w / 2 - width / scale / 2
  const top = box.y + box.h / 2 - height / scale / 2
  return (
    <span
      className={className}
      role="img"
      aria-label={label}
      style={{
        width,
        height,
        backgroundImage: `url(${url})`,
        backgroundSize: `${photo.thumbWidth * scale}px ${photo.thumbHeight * scale}px`,
        backgroundPosition: `${-left * scale}px ${-top * scale}px`,
      }}
    />
  )
}
