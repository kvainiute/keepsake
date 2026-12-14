import * as ort from 'onnxruntime-web'
import { decodeNanodet, NANODET_SIZE, REID_HEIGHT, REID_WIDTH, toNanodetInput, toReidInput } from '../appearance/bodies.ts'
import { computeSignature } from '../appearance/moments.ts'
import type { ScannedBody } from '../appearance/storage.ts'
import { ALIGNED_SIZE, normalize, SFACE_TEMPLATE, similarityTransform, toSfaceInput } from './align.ts'
import { decodeYunet, paddedSize, toYunetInput } from './detect.ts'
import { type Appearance, type FaceWorkerRequest, type FaceWorkerResponse, MAX_BODIES, MIN_BODY_PX, MIN_FACE_PX } from './protocol.ts'
import type { ScannedFace } from './storage.ts'

const SCORE_THRESHOLD = 0.8
const MODELS = '/models/'

// Threads need cross-origin isolation, which the site doesn't enable.
ort.env.wasm.numThreads = 1
ort.env.logLevel = 'error'

type Backend = 'webgpu' | 'wasm'
type Models = {
  detector: ort.InferenceSession
  recognizer: ort.InferenceSession
  bodies: ort.InferenceSession
  reid: ort.InferenceSession
  backend: Backend
}

let models: Promise<Models> | null = null

async function loadModels(): Promise<Models> {
  const backends: Backend[] = 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm']
  let lastError: unknown
  for (const backend of backends) {
    try {
      const options = { executionProviders: [backend], logSeverityLevel: 3 as const }
      const [detector, recognizer, bodies, reid] = await Promise.all([
        ort.InferenceSession.create(`${MODELS}face_detection_yunet_2026may.onnx`, options),
        ort.InferenceSession.create(`${MODELS}face_recognition_sface_2021dec.onnx`, options),
        ort.InferenceSession.create(`${MODELS}object_detection_nanodet_2022nov.onnx`, options),
        // WebGPU has no kernels for this graph's int8 ops, so it runs on WASM.
        ort.InferenceSession.create(`${MODELS}person_reid_youtu_2021nov_int8.onnx`, { ...options, executionProviders: ['wasm'] }),
      ])
      return { detector, recognizer, bodies, reid, backend }
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

async function scan(image: Blob, models: Models, want: { faces: boolean; appearance: boolean }) {
  const bitmap = await createImageBitmap(image)
  try {
    const { width, height } = bitmap
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('No 2D context')
    ctx.drawImage(bitmap, 0, 0)
    const faces = want.faces ? await scanFaces(bitmap, ctx, models) : undefined
    const appearance = want.appearance ? await scanAppearance(bitmap, ctx, models) : undefined
    return { faces: faces?.faces, skippedSmall: faces?.skippedSmall ?? 0, appearance }
  } finally {
    bitmap.close()
  }
}

async function scanFaces(bitmap: ImageBitmap, ctx: OffscreenCanvasRenderingContext2D, { detector, recognizer }: Models) {
  const { width, height } = bitmap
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
}

async function scanAppearance(bitmap: ImageBitmap, ctx: OffscreenCanvasRenderingContext2D, models: Models): Promise<Appearance> {
  const { width, height } = bitmap
  const signature = computeSignature(ctx.getImageData(0, 0, width, height).data, width, height)

  const scale = NANODET_SIZE / Math.max(width, height)
  const square = new OffscreenCanvas(NANODET_SIZE, NANODET_SIZE)
  const squareCtx = square.getContext('2d', { willReadFrequently: true })
  if (!squareCtx) throw new Error('No 2D context')
  squareCtx.drawImage(bitmap, 0, 0, width * scale, height * scale)
  const input = toNanodetInput(squareCtx.getImageData(0, 0, NANODET_SIZE, NANODET_SIZE).data)
  const out = await models.bodies.run({
    [models.bodies.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, NANODET_SIZE, NANODET_SIZE]),
  })
  // Outputs are the three strides' class scores, then the three strides' box distances.
  const tensors = await Promise.all(models.bodies.outputNames.map((n) => out[n].getData() as Promise<Float32Array>))
  const detections = decodeNanodet(tensors.slice(0, 3), tensors.slice(3, 6), scale)

  const crop = new OffscreenCanvas(REID_WIDTH, REID_HEIGHT)
  const cropCtx = crop.getContext('2d', { willReadFrequently: true })
  if (!cropCtx) throw new Error('No 2D context')
  cropCtx.imageSmoothingQuality = 'high'
  const bodies: ScannedBody[] = []
  let skippedSmall = 0
  for (const d of detections) {
    if (d.box.h < MIN_BODY_PX || bodies.length >= MAX_BODIES) {
      skippedSmall++
      continue
    }
    cropCtx.clearRect(0, 0, REID_WIDTH, REID_HEIGHT)
    cropCtx.drawImage(bitmap, d.box.x, d.box.y, d.box.w, d.box.h, 0, 0, REID_WIDTH, REID_HEIGHT)
    const pixels = cropCtx.getImageData(0, 0, REID_WIDTH, REID_HEIGHT).data
    const result = await models.reid.run({
      [models.reid.inputNames[0]]: new ort.Tensor('float32', toReidInput(pixels), [1, 3, REID_HEIGHT, REID_WIDTH]),
    })
    const vector = normalize((await result[models.reid.outputNames[0]].getData()) as Float32Array)
    bodies.push({ box: d.box, score: d.score, vector })
  }
  return { bodies, signature, skippedSmall }
}

self.onmessage = async (event: MessageEvent<FaceWorkerRequest>) => {
  const { photoId, image, faces, appearance } = event.data
  let response: FaceWorkerResponse
  try {
    models ??= loadModels().catch((err) => {
      models = null
      throw err
    })
    const loaded = await models
    response = { ok: true, photoId, backend: loaded.backend, ...(await scan(image, loaded, { faces, appearance })) }
  } catch (err) {
    response = { ok: false, photoId, error: err instanceof Error ? err.name : 'Error' }
  }
  self.postMessage(response)
}
