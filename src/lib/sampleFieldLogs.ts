import type {
  FieldDriveLog,
  FieldSample,
  NeighborMeasurement,
} from './fieldLogParser'

export interface BuiltInFieldTrace {
  id: string
  name: string
  subtitle: string
  description: string
  log: FieldDriveLog
}

interface LatLon {
  lat: number
  lon: number
}

function interpolatePolyline(
  waypoints: readonly LatLon[],
  count: number,
): LatLon[] {
  if (waypoints.length < 2 || count <= 1) {
    return waypoints.length > 0 ? [waypoints[0]] : []
  }

  const segLens: number[] = []
  let totalLen = 0
  for (let i = 0; i < waypoints.length - 1; i++) {
    const d = Math.hypot(
      waypoints[i + 1].lat - waypoints[i].lat,
      waypoints[i + 1].lon - waypoints[i].lon,
    )
    segLens.push(d)
    totalLen += d
  }

  const out: LatLon[] = []
  for (let k = 0; k < count; k++) {
    const target = (k / (count - 1)) * totalLen
    let acc = 0
    let pt = waypoints[waypoints.length - 1]
    for (let i = 0; i < segLens.length; i++) {
      if (acc + segLens[i] >= target || i === segLens.length - 1) {
        const localT = segLens[i] > 1e-12 ? (target - acc) / segLens[i] : 0
        pt = {
          lat:
            waypoints[i].lat + (waypoints[i + 1].lat - waypoints[i].lat) * localT,
          lon:
            waypoints[i].lon + (waypoints[i + 1].lon - waypoints[i].lon) * localT,
        }
        break
      }
      acc += segLens[i]
    }
    out.push(pt)
  }
  return out
}

function deterministicRipple(i: number, seed: number, amp: number): number {
  return (
    Math.sin(i * 0.73 + seed) * amp * 0.6 +
    Math.cos(i * 1.41 + seed * 1.7) * amp * 0.4
  )
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function isoAt(baseMs: number, secOffset: number): string {
  return new Date(baseMs + secOffset * 1000).toISOString()
}

function sinrToDlMbps(sinrDb: number, tech: string): number {
  if (sinrDb < -6) return 0.4
  const linear = 10 ** (sinrDb / 10)
  const bwMhz = tech === '5G' ? 100 : 20
  const cap = tech === '5G' ? 6.0 : 4.8
  const eff = Math.min(cap, 0.7 * Math.log2(1 + linear))
  return round1(Math.max(0.5, bwMhz * eff))
}

function buildUrban5gCorridor(): BuiltInFieldTrace {
  // Real urban street grid in San Francisco SoMa (Mission -> 2nd -> Howard -> 4th -> Folsom)
  const waypoints: LatLon[] = [
    { lat: 37.7897, lon: -122.3965 }, // Mission & 1st
    { lat: 37.7875, lon: -122.3993 }, // Mission & 2nd
    { lat: 37.7852, lon: -122.3964 }, // 2nd & Howard
    { lat: 37.7824, lon: -122.3999 }, // Howard & 3rd
    { lat: 37.7798, lon: -122.4032 }, // Howard & 4th
    { lat: 37.7819, lon: -122.4058 }, // 4th & Mission
  ]

  const count = 144
  const coords = interpolatePolyline(waypoints, count)
  const baseMs = Date.UTC(2026, 4, 15, 17, 15, 0)
  const samples: FieldSample[] = []
  const pciSet = new Set<number>()

  for (let i = 0; i < count; i++) {
    const fade = deterministicRipple(i, 1.3, 1.9)
    const speedKmh = round1(
      Math.max(12, 29 + Math.sin(i * 0.16) * 9 + Math.cos(i * 0.42) * 3),
    )

    let pci = 112
    let rsrpDbm = -82 + fade
    let sinrDb = 16 + fade * 0.7
    let neighbors: NeighborMeasurement[] = []

    if (i < 28) {
      // Strong initial 5G sector on Mission St
      pci = 112
      rsrpDbm = -79 - i * 0.65 + fade
      sinrDb = 17.5 - i * 0.25 + fade * 0.6
      neighbors = [
        { cellId: '501118', pci: 118, rsrpDbm: round1(-103 + i * 0.2 + fade * 0.5) },
        { cellId: '501124', pci: 124, rsrpDbm: round1(-111 + fade * 0.4) },
      ]
    } else if (i >= 28 && i <= 35) {
      // Concrete canyon Coverage Hole (RSRP < -110 dBm for 8 samples, all neighbors also shadowed <= -114 dBm)
      pci = 112
      const depth = Math.sin(((i - 27) / 9) * Math.PI)
      rsrpDbm = -112.5 - depth * 5.8 + fade * 0.35
      sinrDb = -5.2 - depth * 3.8 + fade * 0.3
      neighbors = [
        { cellId: '501118', pci: 118, rsrpDbm: round1(rsrpDbm - 2.2 + fade * 0.25) },
        { cellId: '501124', pci: 124, rsrpDbm: round1(rsrpDbm - 4.8 + fade * 0.25) },
      ]
    } else if (i < 64) {
      // Recovery onto PCI-118 along 2nd St
      pci = 118
      const local = i - 36
      rsrpDbm = -95 + Math.sin((local / 28) * Math.PI) * 14 + fade
      sinrDb = 11.5 + Math.sin((local / 28) * Math.PI) * 7 + fade * 0.6
      neighbors = [
        { cellId: '501112', pci: 112, rsrpDbm: round1(-101 - local * 0.2 + fade * 0.4) },
        { cellId: '501124', pci: 124, rsrpDbm: round1(-103 + local * 0.4 + fade * 0.5) },
      ]
    } else if (i >= 64 && i <= 72) {
      // Dense 2nd & Howard intersection Pilot Pollution (RSRP > -100, SINR < 0, >= 2 neighbors within 5 dB)
      pci = 118
      rsrpDbm = -87.4 + fade * 0.4
      sinrDb = -2.8 - Math.sin(((i - 63) / 10) * Math.PI) * 1.9 + fade * 0.25
      neighbors = [
        { cellId: '501124', pci: 124, rsrpDbm: round1(rsrpDbm - 1.6 + fade * 0.2) },
        { cellId: '501131', pci: 131, rsrpDbm: round1(rsrpDbm - 2.9 - fade * 0.2) },
        { cellId: '501112', pci: 112, rsrpDbm: round1(rsrpDbm - 4.1 + fade * 0.15) },
      ]
    } else if (i < 100) {
      // Clean serving on PCI-124 along Howard St
      pci = 124
      const local = i - 73
      rsrpDbm = -83 - local * 0.32 + fade
      sinrDb = 15.2 - local * 0.22 + fade * 0.6
      neighbors = [
        { cellId: '501131', pci: 131, rsrpDbm: round1(-99 + local * 0.34 + fade * 0.4) },
        { cellId: '501118', pci: 118, rsrpDbm: round1(-102 - local * 0.2 + fade * 0.4) },
      ]
    } else if (i >= 100 && i <= 113) {
      // Unstable cell border: Ping-Pong 124 -> 131 -> 124 -> 131 within 4s intervals
      if (i < 103) pci = 124
      else if (i < 107) pci = 131
      else if (i < 111) pci = 124
      else pci = 131

      rsrpDbm = -93.2 + fade * 0.6
      sinrDb = 2.4 + fade * 0.6
      const altPci = pci === 124 ? 131 : 124
      neighbors = [
        {
          cellId: `501${altPci}`,
          pci: altPci,
          rsrpDbm: round1(rsrpDbm - 1.1 + fade * 0.5),
        },
        { cellId: '501118', pci: 118, rsrpDbm: round1(-106.5 + fade * 0.4) },
      ]
    } else {
      // Stable finish on PCI-131 up 4th St
      pci = 131
      const local = i - 114
      rsrpDbm = -86 + Math.sin((local / 30) * Math.PI) * 9 + fade
      sinrDb = 14.0 + Math.sin((local / 30) * Math.PI) * 5 + fade * 0.5
      neighbors = [
        { cellId: '501124', pci: 124, rsrpDbm: round1(-98 - local * 0.25 + fade * 0.4) },
      ]
    }

    neighbors.sort((a, b) => b.rsrpDbm - a.rsrpDbm)
    pciSet.add(pci)

    const rsrpRounded = round1(rsrpDbm)
    const sinrRounded = round1(sinrDb)
    const dlMbps = sinrToDlMbps(sinrRounded, '5G')
    const ulMbps = round1(Math.max(0.2, dlMbps * 0.16))
    const rsrqDb = round1(Math.max(-19.5, Math.min(-5.0, -10.5 + sinrRounded * 0.25)))

    samples.push({
      index: i,
      timestampIso: isoAt(baseMs, i),
      timeS: i,
      lat: Number(coords[i].lat.toFixed(6)),
      lon: Number(coords[i].lon.toFixed(6)),
      speedKmh,
      networkTech: '5G',
      cellId: `501${pci}`,
      pci,
      arfcn: 632000,
      rsrpDbm: rsrpRounded,
      rsrqDb,
      sinrDb: sinrRounded,
      dlMbps,
      ulMbps,
      neighbors,
    })
  }

  return {
    id: 'urban-5g-corridor',
    name: 'Urban 5G Sub-6 Corridor (Sample)',
    subtitle: 'SoMa Grid · 144s · 5G n78',
    description:
      'Built-in 1 Hz urban street trace containing a concrete-shadowed Coverage Hole, intersection Pilot Pollution, and Ping-Pong border.',
    log: {
      name: 'Urban 5G Sub-6 Corridor (Built-in Sample)',
      sourceFormat: 'gnettrack',
      delimiter: '\t',
      samples,
      summary: {
        sampleCount: samples.length,
        skippedRows: 0,
        durationS: count - 1,
        uniquePcis: Array.from(pciSet).sort((a, b) => a - b),
        techModes: ['5G'],
        hasNeighbors: true,
        hasSinr: true,
        hasThroughput: true,
      },
      warnings: [],
    },
  }
}

function buildExpresswayMobilityTrace(): BuiltInFieldTrace {
  // Real higher-speed expressway corridor (Embarcadero South -> King St -> I-280 S -> Mariposa)
  const waypoints: LatLon[] = [
    { lat: 37.7818, lon: -122.3886 },
    { lat: 37.7776, lon: -122.3924 },
    { lat: 37.7731, lon: -122.3976 },
    { lat: 37.7676, lon: -122.3948 },
    { lat: 37.7618, lon: -122.3926 },
  ]

  const count = 130
  const coords = interpolatePolyline(waypoints, count)
  const baseMs = Date.UTC(2026, 4, 16, 15, 40, 0)
  const samples: FieldSample[] = []
  const pciSet = new Set<number>()
  const techSet = new Set<string>()

  for (let i = 0; i < count; i++) {
    const fade = deterministicRipple(i, 4.1, 1.7)
    const speedKmh = round1(
      Math.max(58, 76 + Math.sin(i * 0.11) * 11 + Math.cos(i * 0.35) * 3),
    )

    let pci = 204
    let tech = '5G'
    let arfcn = 636000
    let rsrpDbm = -80 + fade
    let sinrDb = 17 + fade * 0.6
    let neighbors: NeighborMeasurement[] = []

    if (i < 42) {
      // Strong expressway sector PCI-204
      pci = 204
      tech = '5G'
      arfcn = 636000
      rsrpDbm = -76 - i * 0.62 + fade
      sinrDb = 19.2 - i * 0.35 + fade * 0.6
      neighbors = [
        { cellId: '602209', pci: 209, rsrpDbm: round1(-104 + i * 0.28 + fade * 0.5) },
        { cellId: '602215', pci: 215, rsrpDbm: round1(-112 + fade * 0.4) },
      ]
    } else if (i >= 42 && i <= 49) {
      // Too-Late Handover episode: PCI-209 is +6 to +24 dB stronger for 6 samples while PCI-204 collapses < -115 dBm / < -5 dB SINR
      pci = 204
      tech = '5G'
      arfcn = 636000
      const step = i - 42
      rsrpDbm = -103.5 - step * 2.3 + fade * 0.3
      sinrDb = 1.5 - step * 1.45 + fade * 0.3
      neighbors = [
        { cellId: '602209', pci: 209, rsrpDbm: round1(-95.0 + step * 0.9 + fade * 0.3) },
        { cellId: '602215', pci: 215, rsrpDbm: round1(-107.0 + fade * 0.3) },
      ]
    } else if (i < 84) {
      // Handover completes onto LTE/5G sector PCI-209
      pci = 209
      tech = '4G'
      arfcn = 1850
      const local = i - 50
      rsrpDbm = -84 - local * 0.35 + fade
      sinrDb = 14.5 - local * 0.25 + fade * 0.5
      neighbors = [
        { cellId: '602215', pci: 215, rsrpDbm: round1(-98 + local * 0.28 + fade * 0.4) },
        { cellId: '602204', pci: 204, rsrpDbm: round1(-106 - local * 0.25 + fade * 0.4) },
      ]
    } else if (i >= 84 && i <= 92) {
      // Brief high-speed Ping-Pong PCI-209 -> PCI-215 -> PCI-209 -> PCI-215 within 4s
      if (i < 86) pci = 209
      else if (i < 89) pci = 215
      else if (i < 92) pci = 209
      else pci = 215
      tech = pci === 215 ? '5G' : '4G'
      arfcn = pci === 215 ? 636000 : 1850
      rsrpDbm = -94.0 + fade * 0.5
      sinrDb = 3.8 + fade * 0.5
      const alt = pci === 209 ? 215 : 209
      neighbors = [
        { cellId: `602${alt}`, pci: alt, rsrpDbm: round1(rsrpDbm - 1.2 + fade * 0.4) },
      ]
    } else {
      // Clean handoff to PCI-222 on I-280 south
      pci = i < 110 ? 215 : 222
      tech = '5G'
      arfcn = 636000
      const local = i - 93
      rsrpDbm = -83 + Math.sin((local / 37) * Math.PI) * 8 + fade
      sinrDb = 15.5 + Math.sin((local / 37) * Math.PI) * 4.5 + fade * 0.5
      const alt = pci === 215 ? 222 : 215
      neighbors = [
        { cellId: `602${alt}`, pci: alt, rsrpDbm: round1(-95 + fade * 0.4) },
      ]
    }

    neighbors.sort((a, b) => b.rsrpDbm - a.rsrpDbm)
    pciSet.add(pci)
    techSet.add(tech)

    const rsrpRounded = round1(rsrpDbm)
    const sinrRounded = round1(sinrDb)
    const dlMbps = sinrToDlMbps(sinrRounded, tech)
    const ulMbps = round1(Math.max(0.3, dlMbps * 0.18))
    const rsrqDb = round1(Math.max(-19.5, Math.min(-5.0, -10.2 + sinrRounded * 0.25)))

    samples.push({
      index: i,
      timestampIso: isoAt(baseMs, i),
      timeS: i,
      lat: Number(coords[i].lat.toFixed(6)),
      lon: Number(coords[i].lon.toFixed(6)),
      speedKmh,
      networkTech: tech,
      cellId: `602${pci}`,
      pci,
      arfcn,
      rsrpDbm: rsrpRounded,
      rsrqDb,
      sinrDb: sinrRounded,
      dlMbps,
      ulMbps,
      neighbors,
    })
  }

  return {
    id: 'expressway-mobility',
    name: 'Expressway LTE/5G Mobility Trace (Sample)',
    subtitle: 'I-280 Corridor · 130s · 4G/5G',
    description:
      'Built-in 1 Hz high-speed corridor trace featuring a Too-Late Handover collapse, sector transitions, and boundary ping-pong.',
    log: {
      name: 'Expressway LTE/5G Mobility Trace (Built-in Sample)',
      sourceFormat: 'gnettrack',
      delimiter: '\t',
      samples,
      summary: {
        sampleCount: samples.length,
        skippedRows: 0,
        durationS: count - 1,
        uniquePcis: Array.from(pciSet).sort((a, b) => a - b),
        techModes: Array.from(techSet),
        hasNeighbors: true,
        hasSinr: true,
        hasThroughput: true,
      },
      warnings: [],
    },
  }
}

export const SAMPLE_FIELD_TRACES: BuiltInFieldTrace[] = [
  buildUrban5gCorridor(),
  buildExpresswayMobilityTrace(),
]

export function getSampleFieldTraceById(id: string): BuiltInFieldTrace {
  return SAMPLE_FIELD_TRACES.find((t) => t.id === id) ?? SAMPLE_FIELD_TRACES[0]
}
