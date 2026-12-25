import {
  parseFieldDriveLog,
  type FieldDriveLog,
} from './fieldLogParser'
import {
  analyzeFieldDriveLog,
  type FieldAnalysisResult,
} from './rfDiagnostics'
import type {
  RfLogWorkerRequest,
  RfLogWorkerResponse,
} from '../workers/rfLogWorker'

export type RfLogExecutionMode = 'worker' | 'sync'

export interface RfLogParseResult {
  status: 'completed'
  requestId: number
  log: FieldDriveLog
  analysis: FieldAnalysisResult
  durationMs: number
  mode: RfLogExecutionMode
}

export interface RfLogStaleResult {
  status: 'stale'
  requestId: number
}

export type RfLogAnalysisOutcome = RfLogParseResult | RfLogStaleResult

export interface WorkerLike {
  postMessage(message: RfLogWorkerRequest): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<RfLogWorkerResponse>) => void,
  ): void
  addEventListener(
    type: 'error',
    listener: (event: ErrorEvent | Event) => void,
  ): void
  terminate(): void
}

export interface RfLogWorkerClientOptions {
  /** Optional custom worker factory (useful for unit tests). Return null to force synchronous fallback. */
  createWorker?: () => WorkerLike | null
}

interface PendingRequest {
  resolve: (outcome: RfLogAnalysisOutcome) => void
  reject: (err: Error) => void
}

export interface RfLogWorkerClient {
  analyze: (rawText: string, fileName?: string) => Promise<RfLogAnalysisOutcome>
  cancelPending: () => void
  dispose: () => void
  getLatestRequestId: () => number
}

function defaultCreateWorker(): WorkerLike | null {
  if (typeof Worker === 'undefined') return null
  try {
    return new Worker(new URL('../workers/rfLogWorker.ts', import.meta.url), {
      type: 'module',
    })
  } catch {
    return null
  }
}

export function createRfLogWorkerClient(
  options: RfLogWorkerClientOptions = {},
): RfLogWorkerClient {
  const workerFactory = options.createWorker ?? defaultCreateWorker

  let worker: WorkerLike | null = null
  let workerUnavailable = false
  let latestRequestId = 0
  const pending = new Map<number, PendingRequest>()

  const markSupersededPendingAsStale = () => {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id)
      entry.resolve({ status: 'stale', requestId: id })
    }
  }

  const ensureWorker = (): WorkerLike | null => {
    if (workerUnavailable) return null
    if (worker) return worker

    const created = workerFactory()
    if (!created) {
      workerUnavailable = true
      return null
    }

    created.addEventListener('message', (event) => {
      const msg = event.data
      if (!msg || typeof msg.requestId !== 'number') return

      // Ignore any stale response from an earlier superseded upload
      if (msg.requestId !== latestRequestId) {
        const staleEntry = pending.get(msg.requestId)
        if (staleEntry) {
          pending.delete(msg.requestId)
          staleEntry.resolve({ status: 'stale', requestId: msg.requestId })
        }
        return
      }

      const entry = pending.get(msg.requestId)
      if (!entry) return
      pending.delete(msg.requestId)

      if (msg.ok) {
        entry.resolve({
          status: 'completed',
          requestId: msg.requestId,
          log: msg.log,
          analysis: msg.analysis,
          durationMs: msg.durationMs,
          mode: 'worker',
        })
      } else {
        entry.reject(new Error(msg.error))
      }
    })

    created.addEventListener('error', (event) => {
      const errMessage =
        'message' in event && typeof event.message === 'string' && event.message
          ? event.message
          : 'Web Worker execution error.'
      for (const [id, entry] of pending.entries()) {
        pending.delete(id)
        entry.reject(new Error(errMessage))
      }
      created.terminate()
      worker = null
      workerUnavailable = true
    })

    worker = created
    return worker
  }

  const analyze = (
    rawText: string,
    fileName?: string,
  ): Promise<RfLogAnalysisOutcome> => {
    markSupersededPendingAsStale()
    const requestId = ++latestRequestId

    const activeWorker = ensureWorker()
    if (!activeWorker) {
      const startedAt = performance.now()
      try {
        const log = parseFieldDriveLog(rawText, fileName)
        const analysis = analyzeFieldDriveLog(log)
        const durationMs = Math.max(
          0,
          Math.round((performance.now() - startedAt) * 10) / 10,
        )
        if (requestId !== latestRequestId) {
          return Promise.resolve({ status: 'stale', requestId })
        }
        return Promise.resolve({
          status: 'completed',
          requestId,
          log,
          analysis,
          durationMs,
          mode: 'sync',
        })
      } catch (err) {
        return Promise.reject(
          err instanceof Error ? err : new Error('Failed to parse RF log.'),
        )
      }
    }

    return new Promise<RfLogAnalysisOutcome>((resolve, reject) => {
      pending.set(requestId, { resolve, reject })
      const payload: RfLogWorkerRequest = { requestId, rawText, fileName }
      activeWorker.postMessage(payload)
    })
  }

  const cancelPending = () => {
    latestRequestId += 1
    markSupersededPendingAsStale()
  }

  const dispose = () => {
    cancelPending()
    if (worker) {
      worker.terminate()
      worker = null
    }
  }

  return {
    analyze,
    cancelPending,
    dispose,
    getLatestRequestId: () => latestRequestId,
  }
}

let sharedClient: RfLogWorkerClient | null = null

export function getSharedRfLogWorkerClient(): RfLogWorkerClient {
  if (!sharedClient) {
    sharedClient = createRfLogWorkerClient()
  }
  return sharedClient
}
