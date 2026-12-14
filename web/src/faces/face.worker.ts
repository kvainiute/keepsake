import * as ort from 'onnxruntime-web'
import { ALIGNED_SIZE, normalize, SFACE_TEMPLATE, similarityTransform, toSfaceInput } from './align.ts'
import { decodeYunet, paddedSize, toYunetInput } from './detect.ts'
import { type FaceWorkerRequest, type FaceWorkerResponse, MIN_FACE_PX } from './protocol.ts'
import type { ScannedFace } from './storage.ts'

const SCORE_THRESHOLD = 0.8
const MODELS = '/models/'

// Threads need cross-origin isolation, which the site doesn't enable.
ort.env.wasm.numThreads = 1
ort.env.logLevel = 'error'

type Backend = 'webgpu' | 'wasm'
type Models = { detector: ort.InferenceSession; recognizer: ort.InferenceSession; backend: Backend }

let models: Promise<Models> | null = null

async function loadModels(): Promise<Models> {
  const backends: Backend[] = 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm']
  let lastError: unknown
  for (const backend of backends) {
    try {
      const options = { executionProviders: [backend] }
      const [detector, recognizer] = await Promise.all([
        ort.InferenceSession.create(`${MODELS}face_detection_yunet_2026may.onnx`, options),
        ort.InferenceSession.create(`${MODELS}face_recognition_sface_2021dec.onnx`, options),
      ])
      return { detector, recognizer, backend }
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

async function scan(image: Blob, { detector, recognizer }: Models) {
  const bitmap = await createImageBitmap(image)
  try {
    const { width, height } = bitmap
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('No 2D context')
    ctx.drawImage(bitmap, 0, 0)
    const padded = paddedSize(width, height)
    const input = toYunetInput(ctx.getImageData(0, 0, width, height).data, width, height, padded)
    const outputs = await detector.run({ input: new ort.Tensor('float32', input, [1, 3, padded.height, padded.width]) })
    const detections = decodeYunet(outputs as never, padded, SCORE_THRESHOLD)

    const crop = new OffscreenCanvas(ALIGNED_SIZE, ALIGNED_SIZE)
    const cropCtx = crop.getContext('2d', { willReadFrequently: true })
    if (!cropCtx) throw new Error('No 2D context')
    cropCtx.imageSmoothingQuality = 'high'

    const faces: ScannedFace[] = []
    let skippedSmall = 0
    for (const d of detections) {
      if (Math.min(d.box.w, d.box.h) < MIN_FACE_PX) {
        skippedSmall++
        continue
      }
      cropCtx.setTransform(1, 0, 0, 1, 0, 0)
      cropCtx.clearRect(0, 0, ALIGNED_SIZE, ALIGNED_SIZE)
      cropCtx.setTransform(...similarityTransform(d.landmarks, SFACE_TEMPLATE))
      cropCtx.drawImage(bitmap, 0, 0)
      const pixels = cropCtx.getImageData(0, 0, ALIGNED_SIZE, ALIGNED_SIZE).data
      const result = await recognizer.run({
        data: new ort.Tensor('float32', toSfaceInput(pixels), [1, 3, ALIGNED_SIZE, ALIGNED_SIZE]),
      })
      faces.push({ ...d, vector: normalize((await result.fc1.getData()) as Float32Array) })
    }
    return { faces, skippedSmall }
  } finally {
    bitmap.close()
  }
}

self.onmessage = async (event: MessageEvent<FaceWorkerRequest>) => {
  const { photoId, image } = event.data
  let response: FaceWorkerResponse
  try {
    models ??= loadModels().catch((err) => {
      models = null
      throw err
    })
    const loaded = await models
    response = { ok: true, photoId, backend: loaded.backend, ...(await scan(image, loaded)) }
  } catch (err) {
    response = { ok: false, photoId, error: err instanceof Error ? err.name : 'Error' }
  }
  self.postMessage(response)
}
