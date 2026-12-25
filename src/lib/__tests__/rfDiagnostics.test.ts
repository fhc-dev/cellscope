import { describe, expect, it } from 'vitest'
import type { FieldDriveLog, FieldSample } from '../fieldLogParser'
import {
  analyzeFieldDriveLog,
  computePercentile,
  exportDiagnosticReportJson,
  haversineKm,
} from '../rfDiagnostics'
import { SAMPLE_FIELD_TRACES } from '../sampleFieldLogs'

function makeSample(
  index: number,
  overrides: Partial<FieldSample> = {},
): FieldSample {
  return {
    index,
    timestampIso: `2026-05-15T12:00:${String(index).padStart(2, '0')}Z`,
    timeS: index,
    lat: 37.78 + index * 0.0001,
    lon: -122.4,
    speedKmh: 36,
    networkTech: '5G',
    cellId: '501101',
    pci: 101,
    arfcn: 632000,
    rsrpDbm: -85,
    rsrqDb: -9,
    sinrDb: 15,
    dlMbps: 220,
    ulMbps: 35,
    neighbors: [],
    ...overrides,
  }
}

function wrapLog(samples: FieldSample[]): FieldDriveLog {
  return {
    name: 'Synthetic Test Log',
    sourceFormat: 'gnettrack',
    delimiter: '\t',
    samples,
    summary: {
      sampleCount: samples.length,
      skippedRows: 0,
      durationS: samples.length > 1 ? samples[samples.length - 1].timeS : 0,
      uniquePcis: Array.from(new Set(samples.map((s) => s.pci))),
      techModes: ['5G'],
      hasNeighbors: samples.some((s) => s.neighbors.length > 0),
      hasSinr: samples.some((s) => s.sinrDb !== null),
      hasThroughput: samples.some((s) => s.dlMbps !== null),
    },
    warnings: [],
  }
}

describe('Haversine & Percentile KPI Math', () => {
  it('computes accurate Haversine distance in kilometers', () => {
    // 1 degree of latitude is ~111.195 km
    const dLat = haversineKm(37.0, -122.0, 38.0, -122.0)
    expect(dLat).toBeCloseTo(111.195, 1)
    expect(haversineKm(37.78, -122.4, 37.78, -122.4)).toBe(0)
  })

  it('computes linear-interpolated P10 percentile accurately', () => {
    const vals = [-120, -110, -100, -95, -90, -88, -85, -82, -80, -75, -70]
    expect(computePercentile(vals, 10)).toBeCloseTo(-110, 5)
  })
})

describe('Automated RF Fault Detectors (rfDiagnostics.ts)', () => {
  it('detects Coverage Hole when RSRP < -110 dBm for >= 3 consecutive samples with no neighbor > -105 dBm', () => {
    const samples = [
      makeSample(0, { rsrpDbm: -92 }),
      makeSample(1, {
        rsrpDbm: -112,
        neighbors: [{ cellId: '2', pci: 102, rsrpDbm: -108 }],
      }),
      makeSample(2, {
        rsrpDbm: -116,
        neighbors: [{ cellId: '2', pci: 102, rsrpDbm: -109 }],
      }),
      makeSample(3, {
        rsrpDbm: -114,
        neighbors: [{ cellId: '2', pci: 102, rsrpDbm: -106 }],
      }),
      // Neighbor > -105 breaks the coverage hole condition
      makeSample(4, {
        rsrpDbm: -113,
        neighbors: [{ cellId: '2', pci: 102, rsrpDbm: -102 }],
      }),
      makeSample(5, { rsrpDbm: -88 }),
    ]

    const { faults, kpis } = analyzeFieldDriveLog(wrapLog(samples))
    const holes = faults.filter((f) => f.type === 'COVERAGE_HOLE')
    expect(holes).toHaveLength(1)
    expect(holes[0].startIdx).toBe(1)
    expect(holes[0].endIdx).toBe(3)
    expect(holes[0].metrics.minRsrpDbm).toBe(-116)
    expect(kpis.faultCounts.coverageHole).toBe(1)
  })

  it('detects Pilot Pollution when RSRP > -100 dBm, SINR < 0 dB, and >= 2 neighbors within 5 dB for >= 2 samples', () => {
    const samples = [
      makeSample(0, { rsrpDbm: -86, sinrDb: 12 }),
      makeSample(1, {
        rsrpDbm: -88,
        sinrDb: -2.4,
        neighbors: [
          { cellId: '2', pci: 102, rsrpDbm: -90 },
          { cellId: '3', pci: 103, rsrpDbm: -92 },
        ],
      }),
      makeSample(2, {
        rsrpDbm: -87,
        sinrDb: -3.5,
        neighbors: [
          { cellId: '2', pci: 102, rsrpDbm: -89 },
          { cellId: '3', pci: 103, rsrpDbm: -91 },
        ],
      }),
      makeSample(3, { rsrpDbm: -85, sinrDb: 11 }),
    ]

    const { faults, kpis } = analyzeFieldDriveLog(wrapLog(samples))
    const pp = faults.filter((f) => f.type === 'PILOT_POLLUTION')
    expect(pp).toHaveLength(1)
    expect(pp[0].startIdx).toBe(1)
    expect(pp[0].endIdx).toBe(2)
    expect(pp[0].involvedPcis).toEqual(expect.arrayContaining([101, 102, 103]))
    expect(kpis.faultCounts.pilotPollution).toBe(1)
  })

  it('detects Ping-Pong Handover on A -> B -> A within <= 10s and ignores returns > 10s', () => {
    const samples = [
      makeSample(0, { timeS: 0, pci: 101 }),
      makeSample(1, { timeS: 2, pci: 102 }),
      makeSample(2, { timeS: 7, pci: 101 }), // 5s return -> PING_PONG
      makeSample(3, { timeS: 22, pci: 102 }), // 15s return -> NOT ping-pong
    ]

    const { faults, kpis } = analyzeFieldDriveLog(wrapLog(samples))
    const pingPongs = faults.filter((f) => f.type === 'PING_PONG')
    expect(pingPongs).toHaveLength(1)
    expect(pingPongs[0].involvedPcis).toEqual([101, 102])
    expect(kpis.handoverCount).toBe(3)
    expect(kpis.pingPongCount).toBe(1)
  })

  it('detects Too-Late Handover when serving collapses below -115 dBm or -5 dB SINR while neighbor was >= 3 dB stronger for >= 2 prior samples', () => {
    const samples = [
      makeSample(0, {
        pci: 204,
        rsrpDbm: -96,
        sinrDb: 4,
        neighbors: [{ cellId: '2', pci: 209, rsrpDbm: -98 }],
      }),
      makeSample(1, {
        pci: 204,
        rsrpDbm: -105,
        sinrDb: 0.5,
        neighbors: [{ cellId: '2', pci: 209, rsrpDbm: -95 }], // +10 dB lead #1
      }),
      makeSample(2, {
        pci: 204,
        rsrpDbm: -111,
        sinrDb: -2.5,
        neighbors: [{ cellId: '2', pci: 209, rsrpDbm: -93 }], // +18 dB lead #2
      }),
      makeSample(3, {
        pci: 204,
        rsrpDbm: -117.5, // collapsed < -115 dBm
        sinrDb: -7.2, // collapsed < -5 dB
        neighbors: [{ cellId: '2', pci: 209, rsrpDbm: -91 }],
      }),
      makeSample(4, {
        pci: 209,
        rsrpDbm: -90,
        sinrDb: 13,
      }),
    ]

    const { faults, kpis } = analyzeFieldDriveLog(wrapLog(samples))
    const tlho = faults.filter((f) => f.type === 'TOO_LATE_HO')
    expect(tlho).toHaveLength(1)
    expect(tlho[0].servingPci).toBe(204)
    expect(tlho[0].involvedPcis).toEqual([204, 209])
    expect(kpis.faultCounts.tooLateHo).toBe(1)
  })

  it('fires all 4 diagnostic classes naturally across the 2 built-in sample field traces and exports valid JSON', () => {
    const urbanAnalysis = analyzeFieldDriveLog(SAMPLE_FIELD_TRACES[0].log)
    expect(urbanAnalysis.kpis.faultCounts.coverageHole).toBeGreaterThanOrEqual(1)
    expect(urbanAnalysis.kpis.faultCounts.pilotPollution).toBeGreaterThanOrEqual(1)
    expect(urbanAnalysis.kpis.faultCounts.pingPong).toBeGreaterThanOrEqual(1)
    expect(urbanAnalysis.kpis.totalDistanceKm).toBeGreaterThan(0.5)
    expect(urbanAnalysis.kpis.perPciBreakdown.length).toBeGreaterThanOrEqual(3)

    const expAnalysis = analyzeFieldDriveLog(SAMPLE_FIELD_TRACES[1].log)
    expect(expAnalysis.kpis.faultCounts.tooLateHo).toBeGreaterThanOrEqual(1)
    expect(expAnalysis.kpis.faultCounts.pingPong).toBeGreaterThanOrEqual(1)
    expect(expAnalysis.kpis.totalDistanceKm).toBeGreaterThan(1.5)

    const reportJson = exportDiagnosticReportJson(
      SAMPLE_FIELD_TRACES[0].log,
      urbanAnalysis,
    )
    const parsed = JSON.parse(reportJson) as {
      schema: string
      faults: unknown[]
    }
    expect(parsed.schema).toBe('cellscope-field-diagnostics-v4')
    expect(parsed.faults.length).toBe(urbanAnalysis.faults.length)
  })
})
