import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveSignature } from '../appearance/storage.ts'
import { addPhoto, done, openLibrary } from '../library/storage.ts'
import { AgentError, runAgent, type StepResponse, type ToolCall } from './client.ts'
import { browserTools, librarySummary, runPhotoQualityTool, sharpness } from './tools.ts'

let dbName: string
let n = 0
beforeEach(() => {
  dbName = `test-agent-tools-${++n}`
})

async function library(count: number, seconds = (i: number) => i, source: (i: number) => 'camera' | 'file' = () => 'camera') {
  const db = await openLibrary(dbName)
  for (let i = 0; i < count; i++) {
    await addPhoto(db, {
      contentHash: `hash-${i}`,
      takenAt: `2024-06-01T10:00:${String(seconds(i)).padStart(2, '0')}`,
      timeSource: source(i),
      width: 4000,
      height: 3000,
      thumb: new Uint8Array([0xff, 0xd8, i, 0xff, 0xd9]).buffer,
      thumbWidth: 512,
      thumbHeight: 384,
    })
  }
  return db
}

async function addPeople(db: IDBDatabase, people: { id: string; name?: string; hidden?: boolean }[], presence: [string, string, string][]) {
  const tx = db.transaction(['people', 'photoPeople'], 'readwrite')
  for (const p of people) tx.objectStore('people').put({ id: p.id, name: p.name ?? '', createdAt: 0, hidden: p.hidden })
  for (const [photoId, personId, status] of presence) {
    tx.objectStore('photoPeople').put({ photoId, personId, source: 'face', status, score: 1, updatedAt: 0 })
  }
  await done(tx)
}

const call = (name: ToolCall['name'], input: ToolCall['input']): ToolCall => ({ id: 'toolu_1', name, input })

describe('librarySummary', () => {
  it('counts confirmed, visible people by id and never includes names', async () => {
    const db = await library(3)
    await addPeople(
      db,
      [{ id: 'P1', name: 'Grandma' }, { id: 'P2', name: 'Waiter', hidden: true }, { id: 'P3', name: 'Tom' }],
      [
        ['photo_1', 'P1', 'confirmed'],
        ['photo_2', 'P1', 'confirmed'],
        ['photo_2', 'P2', 'confirmed'],
        ['photo_3', 'P3', 'suggested'],
      ],
    )
    const summary = await librarySummary(db, null)
    expect(summary).toEqual({ photos: 3, people: { P1: 2 }, scenes: {}, parts: [{ part: 1, photos: 3, scenes: {} }] })
    expect(JSON.stringify(summary)).not.toMatch(/grandma|waiter|tom/i)
  })
})

describe('sharpness', () => {
  const image = (w: number, h: number, value: (x: number, y: number) => number) => {
    const rgba = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = value(x, y)
        rgba.set([v, v, v, 255], (y * w + x) * 4)
      }
    }
    return rgba
  }

  it('scores crisp edges above a smooth gradient', () => {
    const crisp = sharpness(image(64, 64, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 255 : 0), 64, 64)
    const soft = sharpness(image(64, 64, (x) => x * 4), 64, 64)
    expect(crisp).toBeGreaterThan(0.9)
    expect(soft).toBeLessThan(0.05)
    expect(crisp).toBeLessThanOrEqual(1)
  })

  it('is zero for images too small to measure', () => {
    expect(sharpness(new Uint8ClampedArray(8), 2, 1)).toBe(0)
  })
})

describe('get_photo_quality', () => {
  it('scores known photos and groups near-identical shots', async () => {
    const db = await library(3)
    const same = { grey: new Float32Array(72).map((_, i) => (i * 37) % 255), colors: new Float32Array(48).fill(120) }
    const other = { grey: new Float32Array(72).map((_, i) => (i * 91) % 251), colors: new Float32Array(48).fill(10) }
    await saveSignature(db, 'photo_1', same)
    await saveSignature(db, 'photo_2', same)
    await saveSignature(db, 'photo_3', other)
    const result = await runPhotoQualityTool(db, { photo_ids: ['photo_1', 'photo_2', 'photo_3', 'photo_99'] }, async () => 0.5)
    expect(result).toEqual({
      photos: [
        { id: 'photo_1', sharpness: 0.5, duplicate_group: 1 },
        { id: 'photo_2', sharpness: 0.5, duplicate_group: 1 },
        { id: 'photo_3', sharpness: 0.5 },
      ],
    })
  })

  it('answers bad input and unknown photos with error results', async () => {
    const db = await library(1)
    const run = browserTools(db, null)
    expect(await run(call('get_photo_quality', { photo_ids: ['IMG_0001.jpg'] }))).toEqual({ error: 'bad_input' })
    expect(await run(call('get_photo_quality', { photo_ids: [] }))).toEqual({ error: 'bad_input' })
    expect(await run(call('get_photo_quality', { photo_ids: ['photo_42'] }))).toEqual({ error: 'not_found' })
  })
})

describe('original file names', () => {
  it('never reach anything sent to the assistant', async () => {
    const db = await library(2)
    const named = { contentHash: 'hash-0', takenAt: '2024-06-01T10:00:00', timeSource: 'camera' as const, width: 4000, height: 3000 }
    await addPhoto(db, { ...named, thumb: new Uint8Array([0xff, 0xd8, 0, 0xff, 0xd9]).buffer, thumbWidth: 512, thumbHeight: 384 }, 'Jonas_wedding/CANARY_0001.JPG')
    const run = browserTools(db, null)
    const sent = [
      await librarySummary(db, null),
      await run(call('search_photos', { scene: '', person_ids: [], limit: 10 })),
      await runPhotoQualityTool(db, { photo_ids: ['photo_1', 'photo_2'] }, async () => 0.5),
    ]
    expect(JSON.stringify(sent)).not.toMatch(/canary|jonas|\.jpg/i)
  })
})

describe('search_photos without the search model', () => {
  it('filters by people and returns only ids', async () => {
    const db = await library(3)
    await addPeople(db, [{ id: 'P1', name: 'Grandma' }], [['photo_2', 'P1', 'confirmed']])
    const run = browserTools(db, null)
    expect(await run(call('search_photos', { scene: '', person_ids: ['P1'], limit: 10 }))).toEqual({
      total: 1,
      photos: [{ id: 'photo_2', part: 1, order: 1, person_ids: ['P1'], scenes: [] }],
    })
  })

  it('gives no order to photos whose time is only the file date', async () => {
    const db = await library(3, (i) => i, (i) => (i === 0 ? 'file' : 'camera'))
    const run = browserTools(db, null)
    expect(await run(call('search_photos', { scene: '', person_ids: [], limit: 10 }))).toEqual({
      total: 3,
      photos: [
        { id: 'photo_2', part: 1, order: 0, person_ids: [], scenes: [] },
        { id: 'photo_3', part: 1, order: 1, person_ids: [], scenes: [] },
        { id: 'photo_1', part: 2, person_ids: [], scenes: [] },
      ],
    })
  })

  it('orders by capture time, not import order, and reports matches past the limit', async () => {
    const db = await library(3, (i) => 30 - i * 10)
    const run = browserTools(db, null)
    expect(await run(call('search_photos', { scene: '', person_ids: [], limit: 2 }))).toEqual({
      total: 3,
      photos: [
        { id: 'photo_3', part: 1, order: 0, person_ids: [], scenes: [] },
        { id: 'photo_2', part: 1, order: 1, person_ids: [], scenes: [] },
      ],
    })
  })

  it('says a scene filter is not available', async () => {
    const db = await library(1)
    const run = browserTools(db, null)
    expect(await run(call('search_photos', { scene: 'cake', person_ids: [], limit: 10 }))).toEqual({ error: 'bad_input' })
    expect(await run(call('search_photos', { scene: '', person_ids: ['Grandma'], limit: 10 }))).toEqual({ error: 'bad_input' })
    expect(await run(call('search_photos', { part: 2, scene: '', person_ids: [], limit: 10 }))).toEqual({ error: 'bad_input' })
  })

  it('searches one part and leaves out parts the user skipped', async () => {
    const db = await library(6, (i) => (i < 3 ? i : 40 + i))
    const longGap = await import('../day/storage.ts')
    const day = await longGap.refreshDay(db)
    expect(day.parts).toHaveLength(1)
    await longGap.splitPartAt(db, 'photo_4')
    const [, second] = (await longGap.loadDay(db)).parts
    const run = browserTools(db, null)
    const ids = async (part: number) =>
      ((await run(call('search_photos', { part, scene: '', person_ids: [], limit: 10 }))) as { photos: { id: string }[] }).photos.map((p) => p.id)
    expect(await ids(2)).toEqual(['photo_4', 'photo_5', 'photo_6'])
    await longGap.setPartSkipped(db, second.id, true)
    expect(await ids(0)).toEqual(['photo_1', 'photo_2', 'photo_3'])
    expect(await run(call('search_photos', { part: 2, scene: '', person_ids: [], limit: 10 }))).toEqual({ error: 'bad_input' })
  })
})

describe('runAgent', () => {
  const step = (over: Partial<StepResponse>): StepResponse => ({
    run_id: 'run_1',
    status: 'needs_tools',
    tool_calls: [],
    validation_errors: [],
    album_plan: null,
    ...over,
  })
  const respond = (...bodies: (StepResponse | number)[]) => {
    const sent: unknown[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string))
      const body = bodies.shift()
      return typeof body === 'number'
        ? new Response('{}', { status: body })
        : new Response(JSON.stringify(body), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    return { sent, fetchMock }
  }
  afterEach(() => vi.unstubAllGlobals())

  it('answers tool calls, continues past a rejected plan and reports each step', async () => {
    const plan = { pages: [{ photo_ids: ['photo_1'] }] }
    const { sent } = respond(
      step({ tool_calls: [{ id: 't1', name: 'search_photos', input: {} }, { id: 't2', name: 'get_photo_quality', input: {} }] }),
      step({ validation_errors: ['pages.0: wrong count'] }),
      step({ status: 'done', album_plan: plan }),
    )
    const seen: StepResponse[] = []
    const runTool = async (c: ToolCall) => {
      if (c.name === 'get_photo_quality') throw new Error('decode failed')
      return { total: 1, photos: [{ id: 'photo_1' as const, order: 0, person_ids: [], scenes: [] }] }
    }
    const final = await runAgent({ instruction: 'an album for P1', library_summary: { photos: 1, people: {}, scenes: {}, parts: [] }, album: { pages: 10, photos_per_page: 2 } }, runTool, (s) => seen.push(s))
    expect(final.album_plan).toEqual(plan)
    expect(seen.map((s) => s.validation_errors)).toEqual([[], ['pages.0: wrong count'], []])
    expect(sent[1]).toEqual({
      tool_results: [
        { tool_call_id: 't1', content: { total: 1, photos: [{ id: 'photo_1', order: 0, person_ids: [], scenes: [] }] } },
        { tool_call_id: 't2', content: { error: 'tool_failed' }, is_error: true },
      ],
    })
    expect(sent[2]).toEqual({ tool_results: [] })
  })

  it('marks error results and can resume a step that failed upstream', async () => {
    respond(step({ tool_calls: [{ id: 't1', name: 'get_photo_quality', input: {} }] }), 502)
    const runTool = async () => ({ error: 'not_found' as const })
    const err = await runAgent({ instruction: 'x', library_summary: { photos: 0, people: {}, scenes: {}, parts: [] }, album: { pages: 10, photos_per_page: 2 } }, runTool).catch((e) => e)
    expect(err).toBeInstanceOf(AgentError)
    expect(err.status).toBe(502)
    expect(err.resume).toEqual({
      runId: 'run_1',
      toolResults: [{ tool_call_id: 't1', content: { error: 'not_found' }, is_error: true }],
    })

    const { sent, fetchMock } = respond(step({ status: 'done', album_plan: { pages: [] } }))
    await runAgent(err.resume, runTool)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/agent/runs/run_1/steps')
    expect(sent[0]).toEqual({ tool_results: err.resume.toolResults })
  })

  it('throws the status when the run cannot start', async () => {
    respond(402)
    const err = await runAgent({ instruction: 'x', library_summary: { photos: 0, people: {}, scenes: {}, parts: [] }, album: { pages: 10, photos_per_page: 2 } }, async () => ({ photos: [] })).catch((e) => e)
    expect(err).toMatchObject({ status: 402, resume: null })
  })
})
