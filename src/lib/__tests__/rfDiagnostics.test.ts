import { describe, expect, it } from 'vitest'
import {
  parseFieldDriveLog,
  type FieldDriveLog,
  type FieldSample,
} from '../fieldLogParser'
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

  it('parses and runs full RF diagnostics on a 5,000-sample G-NetTrack log in under 500ms', () => {
    const N = 5000
    const lines: string[] = [
      'Timestamp\tLongitude\tLatitude\tSpeed\tNetworkTech\tCellID\tPCI\tARFCN\tLevel\tQual\tSNR\tDL_bitrate\tUL_bitrate\tNCell1\tNRxLev1\tNPCI1\tNCell2\tNRxLev2\tNPCI2',
    ]

    const baseEpochMs = Date.UTC(2026, 4, 15, 8, 0, 0)
    for (let i = 0; i < N; i++) {
      const iso = new Date(baseEpochMs + i * 1000).toISOString()
      const lat = 37.75 + i * 0.00008
      const lon = -122.42 + Math.sin(i * 0.01) * 0.002
      let pci = 101 + (Math.floor(i / 500) % 6)
      let rsrp = -84 - (i % 15) * 0.6
      let sinr = 14 - (i % 10) * 0.5
      let dlKbps = 240_000
      let n1Pci = pci + 1
      let n1Rsrp = rsrp - 9
      let n2Pci = pci + 2
      let n2Rsrp = rsrp - 14

      // Embed a Coverage Hole (samples 800..809)
      if (i >= 800 && i <= 809) {
        rsrp = -115.5
        sinr = -3.2
        dlKbps = 4_000
        n1Rsrp = -109
        n2Rsrp = -112
      }
      // Embed Pilot Pollution (samples 1800..1807)
      else if (i >= 1800 && i <= 1807) {
        rsrp = -88
        sinr = -2.4
        dlKbps = 18_000
        n1Rsrp = -90
        n2Rsrp = -91.5
      }
      // Embed Ping-Pong Handover (samples 2800..2806)
      else if (i === 2802 || i === 2803) {
        pci = 309
      }
      // Embed Too-Late Handover (samples 3800..3804)
      else if (i >= 3800 && i <= 3802) {
        pci = 401
        rsrp = -104 - (i - 3800) * 4
        sinr = 1 - (i - 3800) * 2
        n1Pci = 402
        n1Rsrp = -92
      } else if (i === 3803) {
        pci = 401
        rsrp = -118.2
        sinr = -7.4
        n1Pci = 402
        n1Rsrp = -90.5
      }

      lines.push(
        `${iso}\t${lon.toFixed(6)}\t${lat.toFixed(6)}\t42.0\t5G\t50${pci}\t${pci}\t632000\t${rsrp.toFixed(1)}\t-10.0\t${sinr.toFixed(1)}\t${dlKbps}\t28000\t50${n1Pci}\t${n1Rsrp.toFixed(1)}\t${n1Pci}\t50${n2Pci}\t${n2Rsrp.toFixed(1)}\t${n2Pci}`,
      )
    }

    const rawTsv = lines.join('\n')

    const t0 = performance.now()
    const parsed = parseFieldDriveLog(rawTsv, 'synthetic-5k-gnettrack.txt')
    const analysis = analyzeFieldDriveLog(parsed)
    const elapsedMs = performance.now() - t0

    expect(parsed.sourceFormat).toBe('gnettrack')
    expect(parsed.samples).toHaveLength(N)
    expect(analysis.kpis.sampleCount).toBe(N)
    expect(analysis.kpis.totalDistanceKm).toBeGreaterThan(20)
    expect(analysis.kpis.faultCounts.coverageHole).toBeGreaterThanOrEqual(1)
    expect(analysis.kpis.faultCounts.pilotPollution).toBeGreaterThanOrEqual(1)
    expect(analysis.kpis.faultCounts.pingPong).toBeGreaterThanOrEqual(1)
    expect(analysis.kpis.faultCounts.tooLateHo).toBeGreaterThanOrEqual(1)
    expect(elapsedMs).toBeLessThan(500)
  })
})
