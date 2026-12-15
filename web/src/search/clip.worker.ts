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

// WebGPU runs these 8-bit models without error but returns nearly the same vector for every input.
const fetchModel = createDownloadTracker((m) => self.postMessage(m))
const createSession = async (file: string) =>
  ort.InferenceSession.create(await fetchModel(`${MODELS}${file}`), { executionProviders: ['wasm'], logSeverityLevel: 3 })

async function loadText(): Promise<Text> {
  const [session, json, config] = await Promise.all([
    createSession('text_model_quantized.onnx'),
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
  vision ??= retrying(() => createSession('vision_model_quantized.onnx'), () => (vision = null))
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
    const vectors = req.kind === 'image' ? [await embedImage(req.image)] : await embedTexts(req.texts)
    response = { ok: true, requestId: req.requestId, vectors }
  } catch (err) {
    response = { ok: false, requestId: req.requestId, error: err instanceof Error ? err.name : 'Error' }
  }
  self.postMessage(response)
}
