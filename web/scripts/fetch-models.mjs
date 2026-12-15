import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(readFileSync(join(here, 'models.json'), 'utf8'))
const outDir = join(here, '..', 'public', 'models')

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

for (const file of manifest.files) {
  const target = join(outDir, file.name)
  if (existsSync(target) && (!file.sha256 || sha256(readFileSync(target)) === file.sha256)) continue

  // opencv_zoo weights are Git LFS objects on media.githubusercontent.com; its licence files are not.
  const source = manifest.sources[file.source]
  const base = !file.sha256 && source.textUrl ? source.textUrl : source.url
  const res = await fetch(base + file.path)
  if (!res.ok) throw new Error(`${file.name}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (file.sha256 && sha256(buf) !== file.sha256) throw new Error(`${file.name}: checksum mismatch`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, buf)
  console.log(`fetched ${file.name} (${buf.length} bytes)`)
}
