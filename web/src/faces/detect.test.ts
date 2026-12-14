import { describe, expect, it } from 'vitest'
import { applyAffine, SFACE_TEMPLATE, similarityTransform } from './align.ts'
import { decodeYunet, iou, nms, paddedSize, STRIDES, scaleFaces, toYunetInput, type YunetOutputs } from './detect.ts'

function emptyOutputs(padded: { width: number; height: number }): Record<string, { data: Float32Array }> {
  const out: Record<string, { data: Float32Array }> = {}
  for (const s of STRIDES) {
    const anchors = (padded.width / s) * (padded.height / s)
    out[`cls_${s}`] = { data: new Float32Array(anchors) }
    out[`obj_${s}`] = { data: new Float32Array(anchors) }
    out[`bbox_${s}`] = { data: new Float32Array(anchors * 4) }
    out[`kps_${s}`] = { data: new Float32Array(anchors * 10) }
  }
  return out
}

describe('YuNet decoding', () => {
  it('pads to a multiple of 32', () => {
    expect(paddedSize(512, 341)).toEqual({ width: 512, height: 352 })
  })

  it('writes BGR planes and leaves the padding black', () => {
    const rgba = new Uint8Array([10, 20, 30, 255])
    const t = toYunetInput(rgba, 1, 1, { width: 2, height: 1 })
    expect(Array.from(t)).toEqual([30, 0, 20, 0, 10, 0])
  })

  it('turns an anchor into a box and landmarks in image pixels', () => {
    const padded = { width: 64, height: 64 }
    const out = emptyOutputs(padded)
    const cols = 64 / 16
    const i = 2 * cols + 1 // row 2, col 1 at stride 16
    out.cls_16.data[i] = 0.9
    out.obj_16.data[i] = 1
    out.bbox_16.data.set([0.5, 0.5, Math.log(2), Math.log(3)], i * 4)
    out.kps_16.data.set([0, 0, 1, 0, 0.5, 0.5, 0, 1, 1, 1], i * 10)
    out.cls_8.data[0] = 0.5 // below threshold once combined with obj = 0

    const [d, ...rest] = decodeYunet(out as YunetOutputs, padded)
    expect(rest).toHaveLength(0)
    expect(d.score).toBeCloseTo(Math.sqrt(0.9), 5)
    expect(d.box.x).toBeCloseTo(24 - 16, 4)
    expect(d.box.y).toBeCloseTo(40 - 24, 4)
    expect(d.box.w).toBeCloseTo(32, 4)
    expect(d.box.h).toBeCloseTo(48, 4)
    expect(d.landmarks[0]).toEqual([16, 32])
    expect(d.landmarks[4]).toEqual([32, 48])
  })

  it('suppresses overlapping boxes, keeping the best score', () => {
    const a = { box: { x: 0, y: 0, w: 10, h: 10 }, landmarks: [], score: 0.9 }
    const b = { box: { x: 1, y: 1, w: 10, h: 10 }, landmarks: [], score: 0.95 }
    const c = { box: { x: 50, y: 50, w: 10, h: 10 }, landmarks: [], score: 0.85 }
    expect(nms([a, b, c], 0.3)).toEqual([b, c])
    expect(iou(a.box, c.box)).toBe(0)
  })

  it('moves faces found on a larger copy into thumbnail coordinates', () => {
    const face = { box: { x: 400, y: 200, w: 80, h: 100 }, landmarks: [[420, 240] as [number, number]], score: 0.9, extra: 1 }
    expect(scaleFaces([face], 0.32)).toEqual([
      { box: { x: 128, y: 64, w: 25.6, h: 32 }, landmarks: [[134.4, 76.8]], score: 0.9, extra: 1 },
    ])
  })
})

describe('alignment', () => {
  it('recovers a known rotation, scale and shift', () => {
    const angle = 0.3
    const scale = 2.5
    const src = SFACE_TEMPLATE.map(([x, y]): [number, number] => [
      scale * (Math.cos(angle) * x - Math.sin(angle) * y) + 40,
      scale * (Math.sin(angle) * x + Math.cos(angle) * y) - 7,
    ])
    const m = similarityTransform(src, SFACE_TEMPLATE)
    src.forEach((p, i) => {
      const [x, y] = applyAffine(m, p)
      expect(x).toBeCloseTo(SFACE_TEMPLATE[i][0], 4)
      expect(y).toBeCloseTo(SFACE_TEMPLATE[i][1], 4)
    })
  })
})
