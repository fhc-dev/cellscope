import type { FieldSample } from './fieldLogParser'
import type { RfFaultEvent, RfFaultType } from './rfDiagnostics'

export interface SimulatedMetricDelta {
  label: string
  before: string
  after: string
  delta: string
}

export interface FixMetricsSnapshot {
  rsrpDbm: number
  sinrDb: number | null
  dlMbps: number | null
  handoversInWindow: number
  pingPongsInWindow: number
  rlfRisk: 'High' | 'Moderate' | 'Cleared'
}

export interface SimulatedFaultFixResult {
  faultId: string
  faultType: RfFaultType
  /** Explicit flag marking all after-metrics as modeled RF projections, never raw measured data. */
  isModeledProjection: true
  projectionLabel: string
  parameterChange: string
  beforeMetrics: FixMetricsSnapshot
  afterMetrics: FixMetricsSnapshot
  deltaSummary: SimulatedMetricDelta[]
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function fmtSigned(n: number, suffix = ''): string {
  const r = round1(n)
  return `${r >= 0 ? '+' : ''}${r.toFixed(1)}${suffix}`
}

function fmtSinr(n: number): string {
  const r = round1(n)
  return `${r >= 0 ? '+' : ''}${r.toFixed(1)}`
}

/**
 * Estimates a realistic post-fix DL throughput (Mbps) using attenuated Shannon
 * spectral-efficiency scaling between before/after SINR values.
 */
function projectDlThroughput(
  beforeDlMbps: number | null,
  beforeSinrDb: number | null,
  afterSinrDb: number | null,
  fallbackMultiplier: number,
): number | null {
  if (beforeDlMbps === null) return null

  const baseline = Math.max(1, beforeDlMbps)
  if (beforeSinrDb !== null && afterSinrDb !== null) {
    const linBefore = Math.pow(10, Math.max(-8, beforeSinrDb) / 10)
    const linAfter = Math.pow(10, Math.min(28, afterSinrDb) / 10)
    const capBefore = Math.max(0.25, Math.log2(1 + linBefore))
    const capAfter = Math.max(0.35, Math.log2(1 + linAfter))
    const ratio = Math.max(1.15, Math.min(4.2, capAfter / capBefore))
    return round1(Math.min(650, baseline * ratio))
  }

  return round1(Math.min(650, baseline * fallbackMultiplier))
}

function extractWindowSamples(
  fault: RfFaultEvent,
  samples: readonly FieldSample[],
): FieldSample[] {
  if (samples.length === 0) return []
  const start = Math.max(0, Math.min(samples.length - 1, fault.startIdx))
  const end = Math.max(start, Math.min(samples.length - 1, fault.endIdx))
  return samples.slice(start, end + 1)
}

function countWindowHandovers(
  fault: RfFaultEvent,
  samples: readonly FieldSample[],
): number {
  if (samples.length < 2) return 0
  const start = Math.max(0, Math.min(samples.length - 1, fault.startIdx))
  const end = Math.max(start, Math.min(samples.length - 1, fault.endIdx))
  const scanStart = Math.max(1, start)
  const scanEnd = Math.min(samples.length - 1, end + 1)

  let transitions = 0
  for (let i = scanStart; i <= scanEnd; i++) {
    if (samples[i].pci !== samples[i - 1].pci) {
      transitions += 1
    }
  }
  return transitions
}

function computeWindowStats(
  fault: RfFaultEvent,
  windowSamples: readonly FieldSample[],
) {
  if (windowSamples.length === 0) {
    const fallbackRsrp =
      typeof fault.metrics.minRsrpDbm === 'number'
        ? fault.metrics.minRsrpDbm
        : -105
    const fallbackSinr =
      typeof fault.metrics.minSinrDb === 'number'
        ? fault.metrics.minSinrDb
        : null
    return {
      meanRsrp: round1(fallbackRsrp),
      minRsrp: round1(fallbackRsrp),
      meanSinr: fallbackSinr !== null ? round1(fallbackSinr) : null,
      minSinr: fallbackSinr !== null ? round1(fallbackSinr) : null,
      meanDl: null as number | null,
      bestNeighborRsrp: null as number | null,
    }
  }

  let rsrpSum = 0
  let minRsrp = windowSamples[0].rsrpDbm
  let sinrSum = 0
  let sinrCount = 0
  let minSinr: number | null = null
  let dlSum = 0
  let dlCount = 0
  let bestNeighborRsrp: number | null = null

  for (let i = 0; i < windowSamples.length; i++) {
    const s = windowSamples[i]
    rsrpSum += s.rsrpDbm
    if (s.rsrpDbm < minRsrp) minRsrp = s.rsrpDbm

    if (s.sinrDb !== null) {
      sinrSum += s.sinrDb
      sinrCount += 1
      if (minSinr === null || s.sinrDb < minSinr) minSinr = s.sinrDb
    }

    if (s.dlMbps !== null) {
      dlSum += s.dlMbps
      dlCount += 1
    }

    for (let n = 0; n < s.neighbors.length; n++) {
      const nRsrp = s.neighbors[n].rsrpDbm
      if (bestNeighborRsrp === null || nRsrp > bestNeighborRsrp) {
        bestNeighborRsrp = nRsrp
      }
    }
  }

  return {
    meanRsrp: round1(rsrpSum / windowSamples.length),
    minRsrp: round1(minRsrp),
    meanSinr: sinrCount > 0 ? round1(sinrSum / sinrCount) : null,
    minSinr: minSinr !== null ? round1(minSinr) : null,
    meanDl: dlCount > 0 ? round1(dlSum / dlCount) : null,
    bestNeighborRsrp:
      bestNeighborRsrp !== null ? round1(bestNeighborRsrp) : null,
  }
}

/**
 * Computes a deterministic Before vs. After RF optimization projection for a
 * detected fault without mutating the raw measured drive-test samples.
 */
export function simulateFaultFix(
  fault: RfFaultEvent,
  samples: readonly FieldSample[],
): SimulatedFaultFixResult {
  const windowSamples = extractWindowSamples(fault, samples)
  const stats = computeWindowStats(fault, windowSamples)
  const rawHandovers = countWindowHandovers(fault, samples)

  switch (fault.type) {
    case 'COVERAGE_HOLE': {
      // Deterministic +7.0 to +9.0 dB RSRP recovery via TX power + antenna tilt optimization
      const beforeRsrp = stats.minRsrp
      const rsrpGainDb = beforeRsrp <= -114 ? 8.5 : 7.5
      const afterRsrp = round1(beforeRsrp + rsrpGainDb)

      const beforeSinr = stats.minSinr
      const sinrGainDb = 5.5
      const afterSinr =
        beforeSinr !== null ? round1(Math.min(22, beforeSinr + sinrGainDb)) : null

      const beforeDl = stats.meanDl
      const afterDl = projectDlThroughput(beforeDl, beforeSinr, afterSinr, 2.2)

      const deltaSummary: SimulatedMetricDelta[] = [
        {
          label: 'Min RSRP',
          before: `${beforeRsrp.toFixed(1)} dBm`,
          after: `${afterRsrp.toFixed(1)} dBm`,
          delta: fmtSigned(rsrpGainDb, ' dB'),
        },
      ]

      if (beforeSinr !== null && afterSinr !== null) {
        deltaSummary.push({
          label: 'Min SINR',
          before: `${fmtSinr(beforeSinr)} dB`,
          after: `${fmtSinr(afterSinr)} dB`,
          delta: fmtSigned(afterSinr - beforeSinr, ' dB'),
        })
      }

      if (beforeDl !== null && afterDl !== null) {
        deltaSummary.push({
          label: 'Est. DL',
          before: `${beforeDl.toFixed(1)} Mbps`,
          after: `${afterDl.toFixed(1)} Mbps`,
          delta: fmtSigned(afterDl - beforeDl, ' Mbps'),
        })
      }

      deltaSummary.push({
        label: 'Coverage Hole',
        before: 'Active',
        after: 'Cleared',
        delta: 'Fixed',
      })

      return {
        faultId: fault.id,
        faultType: fault.type,
        isModeledProjection: true,
        projectionLabel: 'Modeled RF Projection',
        parameterChange: 'Serving TX +3 dB · Mechanical Up-Tilt (-2°)',
        beforeMetrics: {
          rsrpDbm: beforeRsrp,
          sinrDb: beforeSinr,
          dlMbps: beforeDl,
          handoversInWindow: rawHandovers,
          pingPongsInWindow: 0,
          rlfRisk: 'High',
        },
        afterMetrics: {
          rsrpDbm: afterRsrp,
          sinrDb: afterSinr,
          dlMbps: afterDl,
          handoversInWindow: rawHandovers,
          pingPongsInWindow: 0,
          rlfRisk: 'Cleared',
        },
        deltaSummary,
      }
    }

    case 'PILOT_POLLUTION': {
      // Neighbor sector down-tilt restores +6.0 to +8.0 dB SINR & dominant server margin
      const beforeRsrp = stats.meanRsrp
      const afterRsrp = round1(beforeRsrp + 0.5)

      const beforeSinr = stats.minSinr ?? -2.0
      const sinrGainDb = beforeSinr <= -3.0 ? 7.6 : 6.8
      const afterSinr = round1(beforeSinr + sinrGainDb)

      const beforeDl = stats.meanDl
      const afterDl = projectDlThroughput(beforeDl, beforeSinr, afterSinr, 2.4)

      const deltaSummary: SimulatedMetricDelta[] = [
        {
          label: 'SINR',
          before: `${fmtSinr(beforeSinr)} dB`,
          after: `${fmtSinr(afterSinr)} dB`,
          delta: fmtSigned(sinrGainDb, ' dB'),
        },
      ]

      if (beforeDl !== null && afterDl !== null) {
        deltaSummary.push({
          label: 'Est. DL',
          before: `${beforeDl.toFixed(1)} Mbps`,
          after: `${afterDl.toFixed(1)} Mbps`,
          delta: fmtSigned(afterDl - beforeDl, ' Mbps'),
        })
      }

      deltaSummary.push({
        label: 'Dominance Margin',
        before: '< 5 dB',
        after: '≥ 8 dB',
        delta: 'Restored',
      })

      return {
        faultId: fault.id,
        faultType: fault.type,
        isModeledProjection: true,
        projectionLabel: 'Modeled RF Projection',
        parameterChange: 'Down-Tilt Interfering Neighbors (-3° RET)',
        beforeMetrics: {
          rsrpDbm: beforeRsrp,
          sinrDb: beforeSinr,
          dlMbps: beforeDl,
          handoversInWindow: rawHandovers,
          pingPongsInWindow: 0,
          rlfRisk: 'Moderate',
        },
        afterMetrics: {
          rsrpDbm: afterRsrp,
          sinrDb: afterSinr,
          dlMbps: afterDl,
          handoversInWindow: rawHandovers,
          pingPongsInWindow: 0,
          rlfRisk: 'Cleared',
        },
        deltaSummary,
      }
    }

    case 'PING_PONG': {
      // Raise A3 Hysteresis +2 dB and TTT 160ms -> 320ms to suppress rapid A -> B -> A oscillation
      const beforeHandovers = Math.max(2, rawHandovers)
      const beforePingPongs = Math.max(1, Math.floor(beforeHandovers / 2))
      const beforeRsrp = stats.meanRsrp
      const afterRsrp = round1(beforeRsrp + 0.4)

      const beforeSinr = stats.meanSinr
      const afterSinr =
        beforeSinr !== null ? round1(beforeSinr + 1.2) : null

      const beforeDl = stats.meanDl
      const afterDl =
        beforeDl !== null ? round1(Math.min(650, beforeDl * 1.12)) : null

      const deltaSummary: SimulatedMetricDelta[] = [
        {
          label: 'Window HOs',
          before: `${beforeHandovers}`,
          after: '0',
          delta: `-${beforeHandovers}`,
        },
        {
          label: 'Ping-Pongs',
          before: `${beforePingPongs}`,
          after: '0',
          delta: `-${beforePingPongs}`,
        },
      ]

      if (beforeDl !== null && afterDl !== null) {
        deltaSummary.push({
          label: 'Est. DL',
          before: `${beforeDl.toFixed(1)} Mbps`,
          after: `${afterDl.toFixed(1)} Mbps`,
          delta: fmtSigned(afterDl - beforeDl, ' Mbps'),
        })
      }

      return {
        faultId: fault.id,
        faultType: fault.type,
        isModeledProjection: true,
        projectionLabel: 'Modeled RF Projection',
        parameterChange: 'A3 Hysteresis +2 dB · TTT 160 ms → 320 ms',
        beforeMetrics: {
          rsrpDbm: beforeRsrp,
          sinrDb: beforeSinr,
          dlMbps: beforeDl,
          handoversInWindow: beforeHandovers,
          pingPongsInWindow: beforePingPongs,
          rlfRisk: 'Moderate',
        },
        afterMetrics: {
          rsrpDbm: afterRsrp,
          sinrDb: afterSinr,
          dlMbps: afterDl,
          handoversInWindow: 0,
          pingPongsInWindow: 0,
          rlfRisk: 'Cleared',
        },
        deltaSummary,
      }
    }

    case 'TOO_LATE_HO': {
      // Lower A3 offset & shorten TTT so UE hands over to stronger neighbor before RLF drop
      const beforeRsrp = stats.minRsrp
      const targetNeighborRsrp =
        stats.bestNeighborRsrp !== null && stats.bestNeighborRsrp > beforeRsrp + 4
          ? stats.bestNeighborRsrp
          : round1(Math.max(-96, beforeRsrp + 14))
      const afterRsrp = round1(
        Math.max(-103, Math.min(-75, targetNeighborRsrp)),
      )
      const rsrpGainDb = round1(afterRsrp - beforeRsrp)

      const beforeSinr = stats.minSinr ?? -6.0
      const afterSinr = round1(Math.max(4.5, Math.min(18, beforeSinr + 11.5)))
      const sinrGainDb = round1(afterSinr - beforeSinr)

      const beforeDl = stats.meanDl
      const afterDl = projectDlThroughput(beforeDl, beforeSinr, afterSinr, 2.8)

      const deltaSummary: SimulatedMetricDelta[] = [
        {
          label: 'Edge RSRP',
          before: `${beforeRsrp.toFixed(1)} dBm`,
          after: `${afterRsrp.toFixed(1)} dBm`,
          delta: fmtSigned(rsrpGainDb, ' dB'),
        },
        {
          label: 'Edge SINR',
          before: `${fmtSinr(beforeSinr)} dB`,
          after: `${fmtSinr(afterSinr)} dB`,
          delta: fmtSigned(sinrGainDb, ' dB'),
        },
        {
          label: 'RLF Drop Risk',
          before: 'High',
          after: 'Cleared',
          delta: 'Prevented',
        },
      ]

      return {
        faultId: fault.id,
        faultType: fault.type,
        isModeledProjection: true,
        projectionLabel: 'Modeled RF Projection',
        parameterChange: 'A3 Offset -2 dB · TTT 320 ms → 120 ms',
        beforeMetrics: {
          rsrpDbm: beforeRsrp,
          sinrDb: beforeSinr,
          dlMbps: beforeDl,
          handoversInWindow: rawHandovers,
          pingPongsInWindow: 0,
          rlfRisk: 'High',
        },
        afterMetrics: {
          rsrpDbm: afterRsrp,
          sinrDb: afterSinr,
          dlMbps: afterDl,
          handoversInWindow: Math.max(1, rawHandovers),
          pingPongsInWindow: 0,
          rlfRisk: 'Cleared',
        },
        deltaSummary,
      }
    }
  }
}
