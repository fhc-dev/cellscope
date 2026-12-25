import { describe, expect, it, vi } from 'vitest'
import { exportFieldLogToGNetTrackTsv, parseFieldDriveLog } from '../fieldLogParser'
import { analyzeFieldDriveLog } from '../rfDiagnostics'
import {
  createRfLogWorkerClient,
  type WorkerLike,
} from '../rfLogWorkerClient'
import { SAMPLE_FIELD_TRACES } from '../sampleFieldLogs'
import type {
  RfLogWorkerRequest,
  RfLogWorkerResponse,
} from '../../workers/rfLogWorker'

class MockRfWorker implements WorkerLike {
  public readonly posted: RfLogWorkerRequest[] = []
  public terminated = false
  private messageListeners: Array<
    (event: MessageEvent<RfLogWorkerResponse>) => void
  > = []
  private errorListeners: Array<(event: ErrorEvent | Event) => void> = []

  postMessage(message: RfLogWorkerRequest): void {
    this.posted.push(message)
  }

  addEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: MessageEvent<RfLogWorkerResponse>) => void)
      | ((event: ErrorEvent | Event) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.push(
        listener as (event: MessageEvent<RfLogWorkerResponse>) => void,
      )
    } else {
      this.errorListeners.push(listener as (event: ErrorEvent | Event) => void)
    }
  }

  emitMessage(data: RfLogWorkerResponse): void {
    const evt = { data } as MessageEvent<RfLogWorkerResponse>
    for (const listener of this.messageListeners) {
      listener(evt)
    }
  }

  terminate(): void {
    this.terminated = true
  }
}

describe('RF Log Web Worker Client (rfLogWorkerClient.ts)', () => {
  const sampleTsv = exportFieldLogToGNetTrackTsv(SAMPLE_FIELD_TRACES[0].log)

  it('falls back cleanly to synchronous execution when Worker is unavailable', async () => {
    // In Node/Vitest, typeof Worker === 'undefined' exercises defaultCreateWorker() fallback directly
    const client = createRfLogWorkerClient()

    const result = await client.analyze(sampleTsv, 'urban-sample.txt')
    expect(result.status).toBe('completed')
    if (result.status === 'completed') {
      expect(result.mode).toBe('sync')
      expect(result.log.samples.length).toBe(
        SAMPLE_FIELD_TRACES[0].log.samples.length,
      )
      expect(result.analysis.faults.length).toBeGreaterThanOrEqual(3)
      expect(result.durationMs).toBeGreaterThanOrEqual(0)
    }
  })

  it('uses the Web Worker when available and returns parsed log, faults, and duration', async () => {
    const mockWorker = new MockRfWorker()
    const client = createRfLogWorkerClient({ createWorker: () => mockWorker })

    const promise = client.analyze(sampleTsv, 'drive-log.txt')
    expect(mockWorker.posted).toHaveLength(1)
    expect(mockWorker.posted[0].requestId).toBe(1)
    expect(mockWorker.posted[0].fileName).toBe('drive-log.txt')

    const parsedLog = parseFieldDriveLog(sampleTsv, 'drive-log.txt')
    const analysis = analyzeFieldDriveLog(parsedLog)
    mockWorker.emitMessage({
      requestId: 1,
      ok: true,
      log: parsedLog,
      analysis,
      durationMs: 14.2,
    })

    const result = await promise
    expect(result.status).toBe('completed')
    if (result.status === 'completed') {
      expect(result.mode).toBe('worker')
      expect(result.durationMs).toBe(14.2)
      expect(result.log.samples.length).toBe(parsedLog.samples.length)
      expect(result.analysis.faults.length).toBe(analysis.faults.length)
    }

    client.dispose()
    expect(mockWorker.terminated).toBe(true)
  })

  it('marks superseded in-flight requests as stale and ignores out-of-order worker responses', async () => {
    const mockWorker = new MockRfWorker()
    const client = createRfLogWorkerClient({ createWorker: () => mockWorker })

    const req1Promise = client.analyze(sampleTsv, 'first-upload.txt')
    const req2Promise = client.analyze(sampleTsv, 'second-upload.txt')

    expect(mockWorker.posted).toHaveLength(2)
    expect(mockWorker.posted[0].requestId).toBe(1)
    expect(mockWorker.posted[1].requestId).toBe(2)

    // Superseded request #1 immediately settles as stale
    const res1 = await req1Promise
    expect(res1).toEqual({ status: 'stale', requestId: 1 })

    const log1 = parseFieldDriveLog(sampleTsv, 'first-upload.txt')
    const analysis1 = analyzeFieldDriveLog(log1)
    const log2 = parseFieldDriveLog(sampleTsv, 'second-upload.txt')
    const analysis2 = analyzeFieldDriveLog(log2)

    // Late response for stale request #1 must be ignored and must NOT resolve request #2
    const req2ResolvedSpy = vi.fn()
    void req2Promise.then(req2ResolvedSpy)

    mockWorker.emitMessage({
      requestId: 1,
      ok: true,
      log: log1,
      analysis: analysis1,
      durationMs: 25,
    })
    await Promise.resolve()
    expect(req2ResolvedSpy).not.toHaveBeenCalled()

    // Response for active request #2 resolves cleanly
    mockWorker.emitMessage({
      requestId: 2,
      ok: true,
      log: log2,
      analysis: analysis2,
      durationMs: 9.5,
    })

    const res2 = await req2Promise
    expect(res2.status).toBe('completed')
    if (res2.status === 'completed') {
      expect(res2.requestId).toBe(2)
      expect(res2.log.name).toBe('second-upload.txt')
      expect(res2.durationMs).toBe(9.5)
    }
  })

  it('cancels in-flight requests cleanly via cancelPending()', async () => {
    const mockWorker = new MockRfWorker()
    const client = createRfLogWorkerClient({ createWorker: () => mockWorker })

    const pendingPromise = client.analyze(sampleTsv, 'aborted.txt')
    client.cancelPending()

    const outcome = await pendingPromise
    expect(outcome).toEqual({ status: 'stale', requestId: 1 })
  })
})
