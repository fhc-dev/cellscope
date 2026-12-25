import { describe, expect, it } from 'vitest'
import type { FieldSample } from '../fieldLogParser'
import { simulateFaultFix } from '../fixSimulator'
import { analyzeFieldDriveLog, type RfFaultEvent } from '../rfDiagnostics'
import { SAMPLE_FIELD_TRACES } from '../sampleFieldLogs'

function findFaultByType(
  traceIdx: number,
  type: RfFaultEvent['type'],
): { fault: RfFaultEvent; samples: FieldSample[] } {
  const trace = SAMPLE_FIELD_TRACES[traceIdx]
  const analysis = analyzeFieldDriveLog(trace.log)
  const fault = analysis.faults.find((f) => f.type === type)
  if (!fault) {
    throw new Error(`Expected fault type ${type} in trace ${trace.id}`)
  }
  return { fault, samples: trace.log.samples }
}

describe('Before/After RF Fix Simulator (fixSimulator.ts)', () => {
  it('models +7 to +9 dB RSRP recovery, SINR & DL lift, and clears Coverage Hole', () => {
    const { fault, samples } = findFaultByType(0, 'COVERAGE_HOLE')
    const result = simulateFaultFix(fault, samples)

    expect(result.isModeledProjection).toBe(true)
    expect(result.faultType).toBe('COVERAGE_HOLE')
    expect(result.parameterChange.length).toBeGreaterThan(5)

    const rsrpGain = result.afterMetrics.rsrpDbm - result.beforeMetrics.rsrpDbm
    expect(rsrpGain).toBeGreaterThanOrEqual(7)
    expect(rsrpGain).toBeLessThanOrEqual(9)
    expect(result.afterMetrics.rlfRisk).toBe('Cleared')

    if (
      result.beforeMetrics.sinrDb !== null &&
      result.afterMetrics.sinrDb !== null
    ) {
      expect(result.afterMetrics.sinrDb).toBeGreaterThan(
        result.beforeMetrics.sinrDb,
      )
    }
    if (
      result.beforeMetrics.dlMbps !== null &&
      result.afterMetrics.dlMbps !== null
    ) {
      expect(result.afterMetrics.dlMbps).toBeGreaterThan(
        result.beforeMetrics.dlMbps,
      )
    }
    expect(result.deltaSummary.length).toBeGreaterThanOrEqual(2)
  })

  it('models +6 to +8 dB SINR improvement and DL throughput gain for Pilot Pollution', () => {
    const { fault, samples } = findFaultByType(0, 'PILOT_POLLUTION')
    const result = simulateFaultFix(fault, samples)

    expect(result.isModeledProjection).toBe(true)
    expect(result.faultType).toBe('PILOT_POLLUTION')
    expect(result.parameterChange).toContain('Down-Tilt')

    expect(result.beforeMetrics.sinrDb).not.toBeNull()
    expect(result.afterMetrics.sinrDb).not.toBeNull()
    const sinrGain =
      (result.afterMetrics.sinrDb ?? 0) - (result.beforeMetrics.sinrDb ?? 0)
    expect(sinrGain).toBeGreaterThanOrEqual(6)
    expect(sinrGain).toBeLessThanOrEqual(8)

    if (
      result.beforeMetrics.dlMbps !== null &&
      result.afterMetrics.dlMbps !== null
    ) {
      expect(result.afterMetrics.dlMbps).toBeGreaterThan(
        result.beforeMetrics.dlMbps,
      )
    }
    expect(result.afterMetrics.rlfRisk).toBe('Cleared')
  })

  it('eliminates rapid ping-pong handovers via A3 hysteresis +2 dB and TTT 160 -> 320 ms', () => {
    const { fault, samples } = findFaultByType(0, 'PING_PONG')
    const result = simulateFaultFix(fault, samples)

    expect(result.isModeledProjection).toBe(true)
    expect(result.faultType).toBe('PING_PONG')
    expect(result.parameterChange).toContain('Hysteresis +2 dB')
    expect(result.parameterChange).toContain('320 ms')
    expect(result.beforeMetrics.handoversInWindow).toBeGreaterThanOrEqual(2)
    expect(result.afterMetrics.handoversInWindow).toBe(0)
    expect(result.beforeMetrics.pingPongsInWindow).toBeGreaterThanOrEqual(1)
    expect(result.afterMetrics.pingPongsInWindow).toBe(0)
    expect(result.afterMetrics.rlfRisk).toBe('Cleared')
  })

  it('triggers earlier handover on Too-Late Handover to prevent RSRP/RLF drop', () => {
    const { fault, samples } = findFaultByType(1, 'TOO_LATE_HO')
    const result = simulateFaultFix(fault, samples)

    expect(result.isModeledProjection).toBe(true)
    expect(result.faultType).toBe('TOO_LATE_HO')
    expect(result.parameterChange).toContain('A3 Offset')
    expect(result.beforeMetrics.rsrpDbm).toBeLessThan(-110)
    expect(result.afterMetrics.rsrpDbm).toBeGreaterThan(-105)
    expect(result.beforeMetrics.rlfRisk).toBe('High')
    expect(result.afterMetrics.rlfRisk).toBe('Cleared')
    if (
      result.beforeMetrics.sinrDb !== null &&
      result.afterMetrics.sinrDb !== null
    ) {
      expect(result.afterMetrics.sinrDb).toBeGreaterThan(
        result.beforeMetrics.sinrDb,
      )
    }
  })

  it('is strictly deterministic and never mutates raw measured samples or fault objects', () => {
    const trace = SAMPLE_FIELD_TRACES[0]
    const analysis = analyzeFieldDriveLog(trace.log)
    const samplesSnapshot = JSON.stringify(trace.log.samples)
    const faultsSnapshot = JSON.stringify(analysis.faults)

    for (const fault of analysis.faults) {
      const firstRun = simulateFaultFix(fault, trace.log.samples)
      const secondRun = simulateFaultFix(fault, trace.log.samples)
      expect(secondRun).toEqual(firstRun)
    }

    expect(JSON.stringify(trace.log.samples)).toBe(samplesSnapshot)
    expect(JSON.stringify(analysis.faults)).toBe(faultsSnapshot)
  })
})
