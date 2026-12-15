import type { SceneLabel } from '../search/scenes.ts'

// Mirrors the contract in server/routers/agent.py. Every value sent must be pseudonymous:
// person ids (P3), photo ids (photo_142), scene labels from SCENE_LABELS and bounded numbers.
// Map names to ids first; the server rejects anything else with a 422.

export type BrowserToolName = 'search_photos' | 'get_photo_quality'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export { SCENE_LABELS, type SceneLabel } from '../search/scenes.ts'

export type PersonId = `P${number}`
export type PhotoId = `photo_${number}`

export interface LibrarySummary {
  photos: number
  people: Partial<Record<PersonId, number>>
  scenes: Partial<Record<SceneLabel, number>>
  parts: { part: number; photos: number; scenes: Partial<Record<SceneLabel, number>> }[]
}

export interface SearchPhotosResult {
  total: number
  photos: { id: PhotoId; part?: number; order?: number; person_ids: PersonId[]; scenes: SceneLabel[] }[]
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

export interface AlbumPlan {
  pages: { photo_ids: string[] }[]
}

// The user's physical album as counts only: its pages and how many prints fit on one.
export interface AlbumSpec {
  pages: number
  photos_per_page: number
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
  album: AlbumSpec
}

// The server treats any capital letter outside an id as a name that slipped through.
export function normaliseInstruction(textWithIds: string): string {
  return textWithIds
    .split(/(\bP\d{1,6}\b|\bphoto_\d{1,9}\b)/)
    .map((part, i) => (i % 2 === 1 ? part : part.toLowerCase()))
    .join('')
}

// `resume` is set when a step failed after its tools ran: posting the same results again retries it.
export class AgentError extends Error {
  readonly status: number
  resume: Resume | null = null

  constructor(status: number) {
    super(`agent request failed (${status})`)
    this.status = status
  }
}

export type Resume = { runId: string; toolResults: ToolResult[] }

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

// Tools report bad input or missing photos as an error result; anything thrown becomes tool_failed.
export type ToolRunner = (call: ToolCall) => Promise<ToolResultContent>

export async function runAgent(
  start: StartRunRequest | Resume,
  runTool: ToolRunner,
  onStep?: (step: StepResponse) => void,
): Promise<StepResponse> {
  let step = 'runId' in start ? await nextStep(start.runId, start.toolResults) : await startRun(start)
  onStep?.(step)
  while (step.status === 'needs_tools') {
    const toolResults = await Promise.all(
      step.tool_calls.map(async (call): Promise<ToolResult> => {
        try {
          const content = await runTool(call)
          return 'error' in content ? { tool_call_id: call.id, content, is_error: true } : { tool_call_id: call.id, content }
        } catch {
          return { tool_call_id: call.id, content: { error: 'tool_failed' }, is_error: true }
        }
      }),
    )
    try {
      step = await nextStep(step.run_id, toolResults)
    } catch (err) {
      if (err instanceof AgentError) err.resume = { runId: step.run_id, toolResults }
      throw err
    }
    onStep?.(step)
  }
  return step
}
