import {
  parseFieldDriveLog,
  type FieldDriveLog,
} from '../lib/fieldLogParser'
import {
  analyzeFieldDriveLog,
  type FieldAnalysisResult,
} from '../lib/rfDiagnostics'

export interface RfLogWorkerRequest {
  requestId: number
  rawText: string
  fileName?: string
}

export interface RfLogWorkerSuccessResponse {
  requestId: number
  ok: true
  log: FieldDriveLog
  analysis: FieldAnalysisResult
  durationMs: number
}

export interface RfLogWorkerErrorResponse {
  requestId: number
  ok: false
  error: string
  durationMs: number
}

export type RfLogWorkerResponse =
  | RfLogWorkerSuccessResponse
  | RfLogWorkerErrorResponse

interface DedicatedWorkerScopeLike {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<RfLogWorkerRequest>) => void,
  ): void
  postMessage(message: RfLogWorkerResponse): void
}

const workerScope = globalThis as unknown as DedicatedWorkerScopeLike

workerScope.addEventListener('message', (event) => {
  const { requestId, rawText, fileName } = event.data
  const startedAt = performance.now()

  try {
    const log = parseFieldDriveLog(rawText, fileName)
    const analysis = analyzeFieldDriveLog(log)
    const durationMs = Math.max(
      0,
      Math.round((performance.now() - startedAt) * 10) / 10,
    )

    workerScope.postMessage({
      requestId,
      ok: true,
      log,
      analysis,
      durationMs,
    })
  } catch (err) {
    const durationMs = Math.max(
      0,
      Math.round((performance.now() - startedAt) * 10) / 10,
    )

    workerScope.postMessage({
      requestId,
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to parse and analyze RF log in Web Worker.',
      durationMs,
    })
  }
})
