import * as ort from 'onnxruntime-web'
import { decodeNanodet, NANODET_SIZE, REID_HEIGHT, REID_WIDTH, toNanodetInput, toReidInput } from '../appearance/bodies.ts'
import { computeSignature } from '../appearance/moments.ts'
import type { ScannedBody } from '../appearance/storage.ts'
import { ALIGNED_SIZE, normalize, SFACE_TEMPLATE, similarityTransform, toSfaceInput } from './align.ts'
import { decodeYunet, paddedSize, scaleFaces, toYunetInput } from './detect.ts'
import {
  type BodyScan,
  type FaceWorkerRequest,
  type FaceWorkerResponse,
  FACE_CROP_PX,
  MAX_BODIES,
  MIN_BODY_PX,
  MIN_FACE_PX,
  type ScanParts,
} from './protocol.ts'
import type { ScannedFace } from './storage.ts'

const SCORE_THRESHOLD = 0.8
const MODELS = '/models/'

// Threads need cross-origin isolation, which the site doesn't enable.
ort.env.wasm.numThreads = 1
ort.env.logLevel = 'error'

type Backend = 'webgpu' | 'wasm'
type FaceModels = { detector: ort.InferenceSession; recognizer: ort.InferenceSession; backend: Backend }
type BodyModels = { bodies: ort.InferenceSession; reid: ort.InferenceSession }

const options = (backend: Backend) => ({ executionProviders: [backend], logSeverityLevel: 3 as const })

let faceModels: Promise<FaceModels> | null = null
let bodyModels: Promise<BodyModels> | null = null

async function loadFaceModels(): Promise<FaceModels> {
  const backends: Backend[] = 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm']
  let lastError: unknown
  for (const backend of backends) {
    try {
      const [detector, recognizer] = await Promise.all([
        ort.InferenceSession.create(`${MODELS}face_detection_yunet_2026may.onnx`, options(backend)),
        ort.InferenceSession.create(`${MODELS}face_recognition_sface_2021dec.onnx`, options(backend)),
      ])
      return { detector, recognizer, backend }
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

// Loaded only when outfits are wanted: about 30 MB more to download.
async function loadBodyModels(backend: Backend): Promise<BodyModels> {
  const [bodies, reid] = await Promise.all([
    ort.InferenceSession.create(`${MODELS}object_detection_nanodet_2022nov.onnx`, options(backend)),
    // WebGPU has no kernels for this graph's int8 ops, so it runs on WASM.
    ort.InferenceSession.create(`${MODELS}person_reid_youtu_2021nov_int8.onnx`, options('wasm')),
  ])
  return { bodies, reid }
}

async function scan(image: Blob, faceImage: Blob | undefined, models: FaceModels, body: BodyModels | null, want: ScanParts) {
  const bitmap = await createImageBitmap(image)
  try {
    const { width, height } = bitmap
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('No 2D context')
    ctx.drawImage(bitmap, 0, 0)
    const faces = want.faces ? await facesFrom(faceImage, bitmap, ctx, models) : undefined
    const signature = want.signature ? computeSignature(ctx.getImageData(0, 0, width, height).data, width, height) : undefined
    const bodies = body ? await scanBodies(bitmap, body) : undefined
    return { faces: faces?.faces, skippedSmall: faces?.skippedSmall ?? 0, signature, bodies }
  } finally {
    bitmap.close()
  }
}

async function facesFrom(faceImage: Blob | undefined, bitmap: ImageBitmap, ctx: OffscreenCanvasRenderingContext2D, models: FaceModels) {
  if (!faceImage) return scanFaces(bitmap, ctx, models)
  const large = await createImageBitmap(faceImage)
  try {
    const largeCtx = new OffscreenCanvas(large.width, large.height).getContext('2d', { willReadFrequently: true })
    if (!largeCtx) throw new Error('No 2D context')
    largeCtx.drawImage(large, 0, 0)
    const found = await scanFaces(large, largeCtx, models)
    return { ...found, faces: scaleFaces(found.faces, bitmap.width / large.width) }
  } finally {
    large.close()
  }
}

async function scanFaces(bitmap: ImageBitmap, ctx: OffscreenCanvasRenderingContext2D, { detector, recognizer }: FaceModels) {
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
  const thumb = new OffscreenCanvas(FACE_CROP_PX, FACE_CROP_PX)
  const thumbCtx = thumb.getContext('2d')
  if (!thumbCtx) throw new Error('No 2D context')
  thumbCtx.imageSmoothingQuality = 'high'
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
    const side = Math.max(d.box.w * 1.4, d.box.h * 1.15)
    const cx = d.box.x + d.box.w / 2
    const cy = d.box.y + d.box.h / 2
    thumbCtx.fillStyle = '#e5e5ea'
    thumbCtx.fillRect(0, 0, FACE_CROP_PX, FACE_CROP_PX)
    thumbCtx.drawImage(bitmap, cx - side / 2, cy - side / 2, side, side, 0, 0, FACE_CROP_PX, FACE_CROP_PX)
    const crop = await (await thumb.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer()
    faces.push({ ...d, vector: normalize((await result.fc1.getData()) as Float32Array), crop })
  }
  return { faces, skippedSmall }
}

async function scanBodies(bitmap: ImageBitmap, models: BodyModels): Promise<BodyScan> {
  const { width, height } = bitmap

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
  return { bodies, skippedSmall }
}

self.onmessage = async (event: MessageEvent<FaceWorkerRequest>) => {
  const { photoId, image, faceImage, ...want } = event.data
  let response: FaceWorkerResponse
  try {
    faceModels ??= loadFaceModels().catch((err) => {
      faceModels = null
      throw err
    })
    const faces = await faceModels
    if (want.bodies) {
      bodyModels ??= loadBodyModels(faces.backend).catch((err) => {
        bodyModels = null
        throw err
      })
    }
    const body = want.bodies ? await bodyModels : null
    response = { ok: true, photoId, backend: faces.backend, ...(await scan(image, faceImage, faces, body, want)) }
  } catch (err) {
    response = { ok: false, photoId, error: err instanceof Error ? err.name : 'Error' }
  }
  self.postMessage(response)
}
