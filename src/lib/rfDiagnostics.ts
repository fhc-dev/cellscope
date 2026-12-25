import type { FieldDriveLog, FieldSample } from './fieldLogParser'

export type RfFaultType =
  | 'COVERAGE_HOLE'
  | 'PILOT_POLLUTION'
  | 'PING_PONG'
  | 'TOO_LATE_HO'

export type RfFaultSeverity = 'critical' | 'warning'

export interface RfFaultEvent {
  id: string
  type: RfFaultType
  label: string
  severity: RfFaultSeverity
  startIdx: number
  endIdx: number
  startTime: number
  endTime: number
  lat: number
  lon: number
  servingPci: number
  involvedPcis: number[]
  metrics: Record<string, number | string>
  rootCause: string
  recommendation: string
}

export interface PciBreakdownRow {
  pci: number
  tech: string
  sampleCount: number
  servingSharePct: number
  meanRsrpDbm: number
  meanSinrDb: number | null
  meanDlMbps: number | null
}

export interface FaultCountsByType {
  total: number
  coverageHole: number
  pilotPollution: number
  pingPong: number
  tooLateHo: number
}

export interface FieldKpiSummary {
  totalDistanceKm: number
  durationS: number
  sampleCount: number
  meanRsrpDbm: number
  p10RsrpDbm: number
  meanSinrDb: number | null
  p10SinrDb: number | null
  meanDlMbps: number | null
  p10DlMbps: number | null
  handoverCount: number
  pingPongCount: number
  pingPongRatePct: number
  faultCounts: FaultCountsByType
  perPciBreakdown: PciBreakdownRow[]
}

export interface FieldAnalysisResult {
  faults: RfFaultEvent[]
  kpis: FieldKpiSummary
}

const EARTH_RADIUS_KM = 6371.0088

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Computes great-circle Haversine distance in kilometers between two WGS-84 coordinates.
 */
export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return EARTH_RADIUS_KM * c
}

/**
 * Computes the p-th percentile (e.g. p = 10 for P10) using linear interpolation.
 */
export function computePercentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0]
  const rank = (Math.max(0, Math.min(100, p)) / 100) * (sorted.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  if (lower === upper) return sorted[lower]
  const weight = rank - lower
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight
}

function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i]
  return sum / values.length
}

/**
 * Detector 1: Coverage Hole
 * Serving RSRP < -110 dBm for >= 3 consecutive samples with no neighbor cell > -105 dBm.
 */
function detectCoverageHoles(samples: readonly FieldSample[]): RfFaultEvent[] {
  const faults: RfFaultEvent[] = []
  let runStart = -1

  const flushRun = (startIdx: number, endIdx: number) => {
    const length = endIdx - startIdx + 1
    if (length < 3) return

    let worstSample = samples[startIdx]
    const pciSet = new Set<number>()
    let maxNeighborRsrp = -Infinity

    for (let i = startIdx; i <= endIdx; i++) {
      const s = samples[i]
      pciSet.add(s.pci)
      if (s.rsrpDbm < worstSample.rsrpDbm) worstSample = s
      if (s.neighbors.length > 0 && s.neighbors[0].rsrpDbm > maxNeighborRsrp) {
        maxNeighborRsrp = s.neighbors[0].rsrpDbm
      }
    }

    const durationS = round1(
      Math.max(samples[endIdx].timeS - samples[startIdx].timeS, length - 1),
    )

    faults.push({
      id: `fault-cov-${startIdx}-${endIdx}`,
      type: 'COVERAGE_HOLE',
      label: 'Coverage Hole',
      severity: 'critical',
      startIdx,
      endIdx,
      startTime: samples[startIdx].timeS,
      endTime: samples[endIdx].timeS,
      lat: worstSample.lat,
      lon: worstSample.lon,
      servingPci: worstSample.pci,
      involvedPcis: Array.from(pciSet),
      metrics: {
        minRsrpDbm: round1(worstSample.rsrpDbm),
        bestNeighborDbm: Number.isFinite(maxNeighborRsrp)
          ? round1(maxNeighborRsrp)
          : 'None',
        samples: length,
        durationS,
      },
      rootCause: `Serving PCI-${worstSample.pci} dropped to ${worstSample.rsrpDbm.toFixed(1)} dBm (< -110 dBm) for ${length} consecutive samples with no viable neighbor above -105 dBm.`,
      recommendation: `Reduce electrical/mechanical downtilt on PCI-${worstSample.pci} toward this corridor, evaluate low-band (700 MHz) fallback coverage, or deploy an infill small cell / repeater to close the RF shadow.`,
    })
  }

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const bestNeighborRsrp =
      s.neighbors.length > 0 ? s.neighbors[0].rsrpDbm : -Infinity
    const isHoleSample = s.rsrpDbm < -110 && bestNeighborRsrp <= -105

    if (isHoleSample) {
      if (runStart === -1) runStart = i
    } else if (runStart !== -1) {
      flushRun(runStart, i - 1)
      runStart = -1
    }
  }
  if (runStart !== -1) {
    flushRun(runStart, samples.length - 1)
  }

  return faults
}

/**
 * Detector 2: Pilot Pollution
 * Serving RSRP > -100 dBm, SINR < 0 dB, and >= 2 neighbor cells within 5 dB of serving RSRP
 * (>= 3 strong overlapping pilots total) for >= 2 consecutive samples.
 */
function detectPilotPollution(samples: readonly FieldSample[]): RfFaultEvent[] {
  const faults: RfFaultEvent[] = []
  let runStart = -1

  const flushRun = (startIdx: number, endIdx: number) => {
    const length = endIdx - startIdx + 1
    if (length < 2) return

    let worstSample = samples[startIdx]
    const pciSet = new Set<number>()
    let maxPilotCount = 3

    for (let i = startIdx; i <= endIdx; i++) {
      const s = samples[i]
      pciSet.add(s.pci)
      const strongNeighbors = s.neighbors.filter(
        (n) => n.rsrpDbm >= s.rsrpDbm - 5,
      )
      strongNeighbors.forEach((n) => {
        if (n.pci !== null) pciSet.add(n.pci)
      })
      maxPilotCount = Math.max(maxPilotCount, 1 + strongNeighbors.length)
      if ((s.sinrDb ?? 0) < (worstSample.sinrDb ?? 0)) {
        worstSample = s
      }
    }

    const worstSinr = worstSample.sinrDb ?? -1
    const involved = Array.from(pciSet)

    faults.push({
      id: `fault-ppol-${startIdx}-${endIdx}`,
      type: 'PILOT_POLLUTION',
      label: 'Pilot Pollution',
      severity: worstSinr <= -3 ? 'critical' : 'warning',
      startIdx,
      endIdx,
      startTime: samples[startIdx].timeS,
      endTime: samples[endIdx].timeS,
      lat: worstSample.lat,
      lon: worstSample.lon,
      servingPci: worstSample.pci,
      involvedPcis: involved,
      metrics: {
        servingRsrpDbm: round1(worstSample.rsrpDbm),
        minSinrDb: round1(worstSinr),
        strongPilots: maxPilotCount,
        samples: length,
      },
      rootCause: `Strong signal (${worstSample.rsrpDbm.toFixed(1)} dBm) degraded to ${worstSinr.toFixed(1)} dB SINR due to ${maxPilotCount} overlapping cells within 5 dB (PCIs ${involved.join(', ')}).`,
      recommendation: `Establish a single dominant server in this intersection by increasing electrical downtilt (+2° to +4°) on overshooting neighbors and verifying PCI mod-3 CRS shift separation.`,
    })
  }

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const strongNeighbors = s.neighbors.filter(
      (n) => n.rsrpDbm >= s.rsrpDbm - 5,
    )
    const isPolluted =
      s.rsrpDbm > -100 &&
      s.sinrDb !== null &&
      s.sinrDb < 0 &&
      strongNeighbors.length >= 2

    if (isPolluted) {
      if (runStart === -1) runStart = i
    } else if (runStart !== -1) {
      flushRun(runStart, i - 1)
      runStart = -1
    }
  }
  if (runStart !== -1) {
    flushRun(runStart, samples.length - 1)
  }

  return faults
}

interface PciTransition {
  idx: number
  timeS: number
  fromPci: number
  toPci: number
}

/**
 * Detector 3: Ping-Pong Handover
 * Serving PCI transitions A -> B -> A within <= 10 seconds.
 */
function detectPingPongHandovers(
  samples: readonly FieldSample[],
  transitions: readonly PciTransition[],
): RfFaultEvent[] {
  const faults: RfFaultEvent[] = []

  for (let i = 1; i < transitions.length; i++) {
    const prev = transitions[i - 1]
    const curr = transitions[i]
    const deltaS = curr.timeS - prev.timeS

    if (
      curr.fromPci === prev.toPci &&
      curr.toPci === prev.fromPci &&
      deltaS <= 10
    ) {
      const anchor = samples[curr.idx]
      faults.push({
        id: `fault-pp-${prev.idx}-${curr.idx}`,
        type: 'PING_PONG',
        label: 'Ping-Pong Handover',
        severity: 'warning',
        startIdx: prev.idx,
        endIdx: curr.idx,
        startTime: prev.timeS,
        endTime: curr.timeS,
        lat: anchor.lat,
        lon: anchor.lon,
        servingPci: curr.toPci,
        involvedPcis: [prev.fromPci, prev.toPci],
        metrics: {
          returnTimeS: round1(deltaS),
          cellA: prev.fromPci,
          cellB: prev.toPci,
          rsrpAtReturnDbm: round1(anchor.rsrpDbm),
        },
        rootCause: `UE bounced PCI-${prev.fromPci} → PCI-${prev.toPci} → PCI-${curr.toPci} within ${deltaS.toFixed(1)}s along an unstable cell border.`,
        recommendation: `Raise Event A3 Hysteresis (+1.5 to +2.0 dB) and Time-to-Trigger (TTT to 320–480 ms) on neighbor relation PCI-${prev.fromPci} ↔ PCI-${prev.toPci} to suppress signaling oscillation.`,
      })
    }
  }

  return faults
}

/**
 * Detector 4: Too-Late Handover
 * Serving RSRP < -115 dBm or SINR < -5 dB while a neighbor cell has been >= 3 dB
 * stronger than serving for >= 2 samples prior to the collapse or handover.
 */
function detectTooLateHandovers(
  samples: readonly FieldSample[],
): RfFaultEvent[] {
  const rawTriggers: {
    startIdx: number
    endIdx: number
    collapseIdx: number
    servingPci: number
    targetPci: number | null
    leadSamples: number
    marginDb: number
  }[] = []

  const hasStrongerNeighbor = (s: FieldSample) =>
    s.neighbors.length > 0 && s.neighbors[0].rsrpDbm >= s.rsrpDbm + 3

  for (let i = 2; i < samples.length; i++) {
    const s = samples[i]
    const prev = samples[i - 1]
    const isCollapsed =
      s.rsrpDbm < -115 || (s.sinrDb !== null && s.sinrDb < -5)

    // Check collapse while staying on same serving cell, or handover immediately after a collapsed sample
    const isHoAfterCollapse =
      s.pci !== prev.pci &&
      (prev.rsrpDbm < -115 || (prev.sinrDb !== null && prev.sinrDb < -5))

    if (!isCollapsed && !isHoAfterCollapse) continue

    const refIdx = isCollapsed ? i : i - 1
    const refSample = samples[refIdx]
    const servingPci = refSample.pci

    // Count consecutive prior samples on the same serving PCI where a neighbor was >= 3 dB stronger
    let leadCount = 0
    let leadStart = refIdx
    for (let j = refIdx - 1; j >= 0; j--) {
      if (samples[j].pci !== servingPci) break
      if (hasStrongerNeighbor(samples[j])) {
        leadCount += 1
        leadStart = j
      } else {
        break
      }
    }

    if (leadCount >= 2) {
      const strongNb =
        refSample.neighbors[0] ?? samples[refIdx - 1].neighbors[0] ?? null
      const targetPci = isHoAfterCollapse
        ? s.pci
        : (strongNb?.pci ?? null)
      const marginDb = strongNb
        ? strongNb.rsrpDbm - refSample.rsrpDbm
        : samples[refIdx - 1].neighbors[0].rsrpDbm - samples[refIdx - 1].rsrpDbm

      rawTriggers.push({
        startIdx: leadStart,
        endIdx: i,
        collapseIdx: refIdx,
        servingPci,
        targetPci,
        leadSamples: leadCount,
        marginDb,
      })
    }
  }

  // Merge contiguous/overlapping triggers from the same serving-cell collapse episode
  const merged: typeof rawTriggers = []
  for (const trig of rawTriggers) {
    const last = merged[merged.length - 1]
    if (
      last &&
      last.servingPci === trig.servingPci &&
      trig.startIdx <= last.endIdx + 2
    ) {
      last.endIdx = Math.max(last.endIdx, trig.endIdx)
      if (samples[trig.collapseIdx].rsrpDbm < samples[last.collapseIdx].rsrpDbm) {
        last.collapseIdx = trig.collapseIdx
      }
      last.leadSamples = Math.max(last.leadSamples, trig.leadSamples)
      last.marginDb = Math.max(last.marginDb, trig.marginDb)
      if (trig.targetPci !== null) last.targetPci = trig.targetPci
    } else {
      merged.push({ ...trig })
    }
  }

  return merged.map((m) => {
    const collapseSample = samples[m.collapseIdx]
    const involved =
      m.targetPci !== null && m.targetPci !== m.servingPci
        ? [m.servingPci, m.targetPci]
        : [m.servingPci]

    return {
      id: `fault-tlho-${m.startIdx}-${m.endIdx}`,
      type: 'TOO_LATE_HO',
      label: 'Too-Late Handover',
      severity: 'critical',
      startIdx: m.startIdx,
      endIdx: m.endIdx,
      startTime: samples[m.startIdx].timeS,
      endTime: samples[m.endIdx].timeS,
      lat: collapseSample.lat,
      lon: collapseSample.lon,
      servingPci: m.servingPci,
      involvedPcis: involved,
      metrics: {
        collapseRsrpDbm: round1(collapseSample.rsrpDbm),
        collapseSinrDb:
          collapseSample.sinrDb !== null ? round1(collapseSample.sinrDb) : '—',
        neighborMarginDb: round1(m.marginDb),
        leadSamples: m.leadSamples,
      },
      rootCause: `Serving PCI-${m.servingPci} collapsed to ${collapseSample.rsrpDbm.toFixed(1)} dBm${collapseSample.sinrDb !== null ? ` / ${collapseSample.sinrDb.toFixed(1)} dB SINR` : ''} while neighbor ${m.targetPci !== null ? `PCI-${m.targetPci}` : 'cell'} was +${m.marginDb.toFixed(1)} dB stronger for ${m.leadSamples} prior samples.`,
      recommendation: `Lower Event A3 Offset/Hysteresis or shorten TTT (e.g., to 160 ms) for high-mobility handover, and add +2 dB Cell Individual Offset (CIO) toward ${m.targetPci !== null ? `PCI-${m.targetPci}` : 'the target sector'}.`,
    }
  })
}

/**
 * Runs all 4 automated RF fault detectors and computes complete Field KPI summary + per-PCI breakdown.
 */
export function analyzeFieldDriveLog(log: FieldDriveLog): FieldAnalysisResult {
  const { samples } = log
  if (samples.length === 0) {
    return {
      faults: [],
      kpis: {
        totalDistanceKm: 0,
        durationS: 0,
        sampleCount: 0,
        meanRsrpDbm: 0,
        p10RsrpDbm: 0,
        meanSinrDb: null,
        p10SinrDb: null,
        meanDlMbps: null,
        p10DlMbps: null,
        handoverCount: 0,
        pingPongCount: 0,
        pingPongRatePct: 0,
        faultCounts: {
          total: 0,
          coverageHole: 0,
          pilotPollution: 0,
          pingPong: 0,
          tooLateHo: 0,
        },
        perPciBreakdown: [],
      },
    }
  }

  // Extract PCI transitions and Haversine distance
  const transitions: PciTransition[] = []
  let totalDistanceKm = 0

  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]
    const curr = samples[i]
    totalDistanceKm += haversineKm(prev.lat, prev.lon, curr.lat, curr.lon)
    if (curr.pci !== prev.pci) {
      transitions.push({
        idx: i,
        timeS: curr.timeS,
        fromPci: prev.pci,
        toPci: curr.pci,
      })
    }
  }

  const coverageHoles = detectCoverageHoles(samples)
  const pilotPollutions = detectPilotPollution(samples)
  const pingPongs = detectPingPongHandovers(samples, transitions)
  const tooLateHos = detectTooLateHandovers(samples)

  const faults = [
    ...coverageHoles,
    ...pilotPollutions,
    ...pingPongs,
    ...tooLateHos,
  ].sort((a, b) => a.startTime - b.startTime || a.startIdx - b.startIdx)

  // Compute aggregate RF KPIs
  const rsrpVals = samples.map((s) => s.rsrpDbm)
  const sinrVals = samples
    .map((s) => s.sinrDb)
    .filter((v): v is number => v !== null)
  const dlVals = samples
    .map((s) => s.dlMbps)
    .filter((v): v is number => v !== null)

  const handoverCount = transitions.length
  const pingPongCount = pingPongs.length
  const pingPongRatePct =
    handoverCount > 0 ? round1((pingPongCount / handoverCount) * 100) : 0

  // Per-PCI breakdown
  const pciBuckets = new Map<
    number,
    {
      tech: string
      rsrps: number[]
      sinrs: number[]
      dls: number[]
    }
  >()

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    let bucket = pciBuckets.get(s.pci)
    if (!bucket) {
      bucket = { tech: s.networkTech, rsrps: [], sinrs: [], dls: [] }
      pciBuckets.set(s.pci, bucket)
    }
    bucket.rsrps.push(s.rsrpDbm)
    if (s.sinrDb !== null) bucket.sinrs.push(s.sinrDb)
    if (s.dlMbps !== null) bucket.dls.push(s.dlMbps)
  }

  const perPciBreakdown: PciBreakdownRow[] = Array.from(pciBuckets.entries())
    .map(([pci, b]) => ({
      pci,
      tech: b.tech,
      sampleCount: b.rsrps.length,
      servingSharePct: round1((b.rsrps.length / samples.length) * 100),
      meanRsrpDbm: round1(meanOf(b.rsrps)),
      meanSinrDb: b.sinrs.length > 0 ? round1(meanOf(b.sinrs)) : null,
      meanDlMbps: b.dls.length > 0 ? round1(meanOf(b.dls)) : null,
    }))
    .sort((a, b) => b.sampleCount - a.sampleCount)

  const durationS =
    samples.length > 1
      ? round1(Math.max(0, samples[samples.length - 1].timeS - samples[0].timeS))
      : 0

  return {
    faults,
    kpis: {
      totalDistanceKm: round2(totalDistanceKm),
      durationS,
      sampleCount: samples.length,
      meanRsrpDbm: round1(meanOf(rsrpVals)),
      p10RsrpDbm: round1(computePercentile(rsrpVals, 10)),
      meanSinrDb: sinrVals.length > 0 ? round1(meanOf(sinrVals)) : null,
      p10SinrDb:
        sinrVals.length > 0 ? round1(computePercentile(sinrVals, 10)) : null,
      meanDlMbps: dlVals.length > 0 ? round1(meanOf(dlVals)) : null,
      p10DlMbps:
        dlVals.length > 0 ? round1(computePercentile(dlVals, 10)) : null,
      handoverCount,
      pingPongCount,
      pingPongRatePct,
      faultCounts: {
        total: faults.length,
        coverageHole: coverageHoles.length,
        pilotPollution: pilotPollutions.length,
        pingPong: pingPongs.length,
        tooLateHo: tooLateHos.length,
      },
      perPciBreakdown,
    },
  }
}

export function exportDiagnosticReportJson(
  log: FieldDriveLog,
  analysis: FieldAnalysisResult,
): string {
  return JSON.stringify(
    {
      schema: 'cellscope-field-diagnostics-v4',
      datasetName: log.name,
      sourceFormat: log.sourceFormat,
      generatedAt: new Date().toISOString(),
      kpis: analysis.kpis,
      faults: analysis.faults,
    },
    null,
    2,
  )
}
