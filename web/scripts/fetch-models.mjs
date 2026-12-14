import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(readFileSync(join(here, 'models.json'), 'utf8'))
const outDir = join(here, '..', 'public', 'models')
mkdirSync(outDir, { recursive: true })

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

for (const file of manifest.files) {
  const target = join(outDir, file.name)
  if (existsSync(target) && (!file.sha256 || sha256(readFileSync(target)) === file.sha256)) continue

  // Model weights are Git LFS objects, served from media.githubusercontent.com.
  const host = file.sha256 ? 'https://media.githubusercontent.com/media' : 'https://raw.githubusercontent.com'
  const url = `${host}/opencv/opencv_zoo/${manifest.commit}/${file.path}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${file.name}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (file.sha256 && sha256(buf) !== file.sha256) throw new Error(`${file.name}: checksum mismatch`)
  writeFileSync(target, buf)
  console.log(`fetched ${file.name} (${buf.length} bytes)`)
}
