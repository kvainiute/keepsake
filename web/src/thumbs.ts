import { useCallback, useEffect, useRef, useState } from 'react'
import { getThumb } from './library/storage.ts'

// Object URLs for thumbnails, loaded on first use and revoked when the component goes away.
export function useThumbUrls(db: IDBDatabase): (photoId: string) => string | undefined {
  const urls = useRef(new Map<string, string | null>())
  const [, bump] = useState(0)

  useEffect(() => {
    const map = urls.current
    return () => {
      for (const u of map.values()) if (u) URL.revokeObjectURL(u)
      map.clear()
    }
  }, [db])

  return useCallback(
    (photoId: string) => {
      const map = urls.current
      if (!map.has(photoId)) {
        map.set(photoId, null)
        void getThumb(db, photoId).then((blob) => {
          if (!blob) return
          map.set(photoId, URL.createObjectURL(blob))
          bump((n) => n + 1)
        })
      }
      return map.get(photoId) ?? undefined
    },
    [db],
  )
}
