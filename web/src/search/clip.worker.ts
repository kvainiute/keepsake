import { Tokenizer } from '@huggingface/tokenizers'
import * as ort from 'onnxruntime-web'
import { createDownloadTracker } from '../modelDownload.ts'
import { normalize } from './rank.ts'
import { CLIP_SIZE, centerCrop, padBatch, toClipInput } from './preprocess.ts'
import type { ClipRequest, ClipResponse } from './protocol.ts'

const MODELS = '/models/clip/'

// Threads need cross-origin isolation, which the site doesn't enable.
ort.env.wasm.numThreads = 1
ort.env.logLevel = 'error'

type Text = { session: ort.InferenceSession; tokenizer: Tokenizer }

let vision: Promise<ort.InferenceSession> | null = null
let text: Promise<Text> | null = null

const fetchModel = createDownloadTracker((m) => self.postMessage(m))

// fp16, not the 8-bit exports: those drift far enough from CLIP to lose smaller things in a photo.
// The text model gives wrong vectors on WebGPU, so only the image model uses it.
async function createSession(file: string, gpu: boolean): Promise<ort.InferenceSession> {
  const bytes = await fetchModel(`${MODELS}${file}`)
  const backends = gpu && 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm']
  let lastError: unknown
  for (const backend of backends) {
    try {
      return await ort.InferenceSession.create(bytes, { executionProviders: [backend], logSeverityLevel: 3 })
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

const TEXT_FILES = ['text_model_fp16.onnx', 'tokenizer.json', 'tokenizer_config.json']

// Downloads the text model into the HTTP cache without loading it, so the first search needs no network.
async function prefetchText(): Promise<void> {
  await Promise.all(TEXT_FILES.map((f) => fetchModel(`${MODELS}${f}`)))
}

async function loadText(): Promise<Text> {
  const [session, json, config] = await Promise.all([
    createSession('text_model_fp16.onnx', false),
    fetch(`${MODELS}tokenizer.json`).then((r) => r.json()),
    fetch(`${MODELS}tokenizer_config.json`).then((r) => r.json()),
  ])
  return { session, tokenizer: new Tokenizer(json, config) }
}

function retrying<T>(load: () => Promise<T>, reset: () => void): Promise<T> {
  return load().catch((err) => {
    reset()
    throw err
  })
}

async function embedImage(image: Blob): Promise<Float32Array> {
  vision ??= retrying(() => createSession('vision_model_fp16.onnx', true), () => (vision = null))
  const session = await vision
  const bitmap = await createImageBitmap(image)
  try {
    const canvas = new OffscreenCanvas(CLIP_SIZE, CLIP_SIZE)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('No 2D context')
    ctx.imageSmoothingQuality = 'high'
    const { x, y, w, h } = centerCrop(bitmap.width, bitmap.height)
    ctx.drawImage(bitmap, x, y, w, h)
    const input = toClipInput(ctx.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE).data)
    const out = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, CLIP_SIZE, CLIP_SIZE]) })
    return normalize((await out.image_embeds.getData()) as Float32Array)
  } finally {
    bitmap.close()
  }
}

async function embedTexts(texts: string[]): Promise<Float32Array[]> {
  text ??= retrying(loadText, () => (text = null))
  const { session, tokenizer } = await text
  const { ids, length } = padBatch(texts.map((t) => tokenizer.encode(t.toLowerCase()).ids))
  const out = await session.run({ input_ids: new ort.Tensor('int64', ids, [texts.length, length]) })
  const data = (await out.text_embeds.getData()) as Float32Array
  const dims = data.length / texts.length
  return texts.map((_, i) => normalize(data.subarray(i * dims, (i + 1) * dims)))
}

self.onmessage = async (event: MessageEvent<ClipRequest>) => {
  const req = event.data
  let response: ClipResponse
  try {
    const vectors =
      req.kind === 'image' ? [await embedImage(req.image)] : req.kind === 'text' ? await embedTexts(req.texts) : (await prefetchText(), [])
    response = { ok: true, requestId: req.requestId, vectors }
  } catch (err) {
    response = { ok: false, requestId: req.requestId, error: err instanceof Error ? err.name : 'Error' }
  }
  self.postMessage(response)
}
