// Mirrors the contract in server/routers/agent.py. Every value sent must be pseudonymous:
// person ids (P3), photo ids (photo_142), scene labels from SCENE_LABELS and bounded numbers.
// Map names to ids first; the server rejects anything else with a 422.

export type BrowserToolName = 'search_photos' | 'get_photo_quality'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

// Shared with SCENE_LABELS in server/pseudonymous.py.
export const SCENE_LABELS = [
  'ceremony',
  'vows',
  'rings',
  'first kiss',
  'speeches',
  'toast',
  'first dance',
  'dancing',
  'dinner',
  'cake',
  'party',
  'group photo',
  'portrait',
  'couple',
  'family',
  'kids',
  'candid',
  'getting ready',
  'venue',
  'decor',
  'details',
  'food',
  'drinks',
  'games',
  'presents',
  'outdoors',
  'beach',
  'mountains',
  'city',
  'landmark',
  'travel',
  'night',
  'sunset',
  'pets',
  'sports',
  'stage',
  'workshop',
  'office',
] as const

export type SceneLabel = (typeof SCENE_LABELS)[number]
export type PersonId = `P${number}`
export type PhotoId = `photo_${number}`

export interface LibrarySummary {
  photos: number
  people: Partial<Record<PersonId, number>>
  scenes: Partial<Record<SceneLabel, number>>
}

export interface SearchPhotosResult {
  photos: { id: PhotoId; person_ids: PersonId[]; scenes: SceneLabel[] }[]
}

export interface PhotoQualityResult {
  photos: { id: PhotoId; sharpness: number; eyes_open?: boolean; duplicate_group?: number }[]
}

export interface ToolErrorResult {
  error: 'tool_failed' | 'not_found' | 'bad_input'
}

export type ToolResultContent = SearchPhotosResult | PhotoQualityResult | ToolErrorResult

export interface ToolCall {
  id: string
  name: BrowserToolName
  input: Record<string, Json>
}

export interface ToolResult {
  tool_call_id: string
  content: ToolResultContent
  is_error?: boolean
}

export type Layout = 'full' | 'pair' | 'trio' | 'grid'

export interface AlbumPlan {
  spreads: { layout: Layout; photo_ids: string[] }[]
}

export interface StepResponse {
  run_id: string
  status: 'needs_tools' | 'done' | 'failed'
  tool_calls: ToolCall[]
  validation_errors: string[]
  album_plan: AlbumPlan | null
}

export interface StartRunRequest {
  instruction: string
  library_summary: LibrarySummary
}

// The server treats any capital letter outside an id as a name that slipped through.
export function normaliseInstruction(textWithIds: string): string {
  return textWithIds
    .split(/(\bP\d{1,6}\b|\bphoto_\d{1,9}\b)/)
    .map((part, i) => (i % 2 === 1 ? part : part.toLowerCase()))
    .join('')
}

export class AgentError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`agent request failed (${status})`)
    this.status = status
  }
}

async function post(path: string, body: unknown): Promise<StepResponse> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new AgentError(res.status)
  return (await res.json()) as StepResponse
}

// 402: no AI credits left. 422: a payload was not pseudonymous or did not answer the pending calls.
export function startRun(request: StartRunRequest): Promise<StepResponse> {
  return post('/api/agent/runs', request)
}

// Answer every call in the previous response's tool_calls. When it had none (the server sent a
// rejected plan back to the model), post an empty list to continue.
export function nextStep(runId: string, toolResults: ToolResult[]): Promise<StepResponse> {
  return post(`/api/agent/runs/${encodeURIComponent(runId)}/steps`, { tool_results: toolResults })
}

export type ToolRunner = (call: ToolCall) => Promise<SearchPhotosResult | PhotoQualityResult>

export async function runAgent(request: StartRunRequest, runTool: ToolRunner): Promise<StepResponse> {
  let step = await startRun(request)
  while (step.status === 'needs_tools') {
    const results = await Promise.all(
      step.tool_calls.map(async (call): Promise<ToolResult> => {
        try {
          return { tool_call_id: call.id, content: await runTool(call) }
        } catch {
          return { tool_call_id: call.id, content: { error: 'tool_failed' }, is_error: true }
        }
      }),
    )
    step = await nextStep(step.run_id, results)
  }
  return step
}
