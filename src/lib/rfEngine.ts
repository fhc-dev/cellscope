export type BandId = 'LTE_700' | 'NR_SUB6_3500' | 'NR_MMWAVE_28000'
export type AntennaPattern = 'omni' | 'sector'

export const DEFAULT_FRONT_TO_BACK_DB = 22

export function getDefaultBeamwidthDeg(band: BandId): number {
  return band === 'NR_MMWAVE_28000' ? 65 : 120
}

export interface BandPreset {
  id: BandId
  label: string
  shortLabel: string
  frequencyMHz: number
  defaultTxPowerDbm: number
  /**
   * Effective offset between total carrier Tx power and single-RE RSRP
   * (incorporating RE power split minus antenna/beamforming gain).
   */
  rsPowerOffsetDb: number
  /** Free-space reference path loss at d0 = 1 m (dB). */
  pl0Db: number
  /** Log-distance path-loss exponent n. */
  pathLossExponent: number
  /** Frequency-dependent multiplier applied to obstacle base attenuation. */
  wallLossMultiplier: number
  /** Effective per-channel thermal noise floor (dBm) for SINR computation. */
  thermalNoiseFloorDbm: number
  /** Carrier channel bandwidth (MHz) for DL throughput estimation. */
  bandwidthMhz: number
  /** Maximum spectral efficiency cap (bps/Hz, e.g., 256QAM MIMO ceiling). */
  maxSpectralEffBpsHz: number
  /** Protocol/control-channel overhead attenuation factor (0..1). */
  overheadFactor: number
}

export const BAND_PRESETS: Record<BandId, BandPreset> = {
  LTE_700: {
    id: 'LTE_700',
    label: 'LTE 700 MHz',
    shortLabel: 'LTE 700',
    frequencyMHz: 700,
    defaultTxPowerDbm: 43,
    rsPowerOffsetDb: 18,
    pl0Db: 29.4,
    pathLossExponent: 2.85,
    wallLossMultiplier: 0.45,
    thermalNoiseFloorDbm: -106,
    bandwidthMhz: 10,
    maxSpectralEffBpsHz: 5.5,
    overheadFactor: 0.75,
  },
  NR_SUB6_3500: {
    id: 'NR_SUB6_3500',
    label: '5G Sub-6 3.5 GHz',
    shortLabel: '5G Sub-6',
    frequencyMHz: 3500,
    defaultTxPowerDbm: 40,
    rsPowerOffsetDb: 18,
    pl0Db: 43.3,
    pathLossExponent: 3.15,
    wallLossMultiplier: 1.0,
    thermalNoiseFloorDbm: -104,
    bandwidthMhz: 100,
    maxSpectralEffBpsHz: 6.5,
    overheadFactor: 0.75,
  },
  NR_MMWAVE_28000: {
    id: 'NR_MMWAVE_28000',
    label: '5G mmWave 28 GHz',
    shortLabel: '5G mmWave',
    frequencyMHz: 28000,
    defaultTxPowerDbm: 44,
    rsPowerOffsetDb: 10,
    pl0Db: 61.4,
    pathLossExponent: 2.9,
    wallLossMultiplier: 2.5,
    thermalNoiseFloorDbm: -100,
    bandwidthMhz: 400,
    maxSpectralEffBpsHz: 6.0,
    overheadFactor: 0.75,
  },
}

export const BAND_LIST: BandPreset[] = [
  BAND_PRESETS.LTE_700,
  BAND_PRESETS.NR_SUB6_3500,
  BAND_PRESETS.NR_MMWAVE_28000,
]

export type ObstacleMaterial = 'glass' | 'concrete' | 'heavy_urban'

export interface MaterialSpec {
  id: ObstacleMaterial
  label: string
  defaultAttenuationDb: number
}

export const OBSTACLE_MATERIALS: Record<ObstacleMaterial, MaterialSpec> = {
  glass: {
    id: 'glass',
    label: 'Glass Partition',
    defaultAttenuationDb: 6,
  },
  concrete: {
    id: 'concrete',
    label: 'Concrete Wall',
    defaultAttenuationDb: 15,
  },
  heavy_urban: {
    id: 'heavy_urban',
    label: 'Heavy Urban Bldg',
    defaultAttenuationDb: 24,
  },
}

export interface Point2D {
  x: number
  y: number
}

export interface CellTower {
  id: string
  pci: number
  label: string
  x: number
  y: number
  band: BandId
  txPowerDbm: number
  /** Antenna horizontal radiation pattern (defaults to 'omni'). */
  antennaPattern?: AntennaPattern
  /** Boresight azimuth in degrees [0..359], where 0° = East (+x), 90° = South (+y). */
  azimuthDeg?: number
  /** 3 dB horizontal half-power beamwidth in degrees (default 120° LTE/Sub-6, 65° mmWave). */
  beamwidthDeg?: number
  /** Front-to-back attenuation floor in dB (default 22 dB). */
  frontToBackDb?: number
}

export interface Obstacle {
  id: string
  label: string
  x: number
  y: number
  width: number
  height: number
  material: ObstacleMaterial
  attenuationDb: number
}

export interface CellMeasurement {
  towerId: string
  pci: number
  band: BandId
  distanceM: number
  pathLossDb: number
  wallLossDb: number
  antennaLossDb: number
  intersectedObstacles: number
  rsrpDbm: number
  sinrDb: number
}

export type LinkState = 'CONNECTED' | 'HO_PENDING' | 'RLF_DROP'

export type TelemetryEventType =
  | 'HANDOVER'
  | 'PING_PONG'
  | 'RLF_CALL_DROP'
  | 'RECOVERY'

export interface HandoverConfig {
  a3OffsetDb: number
  hysteresisDb: number
  tttMs: number
  rlfThresholdDbm: number
  t310Ms: number
  pingPongWindowMs: number
}

export const DEFAULT_HANDOVER_CONFIG: HandoverConfig = {
  a3OffsetDb: 3.0,
  hysteresisDb: 1.5,
  tttMs: 320,
  rlfThresholdDbm: -110,
  t310Ms: 1000,
  pingPongWindowMs: 3000,
}

export interface HandoverState {
  servingTowerId: string | null
  linkState: LinkState
  a3CandidateTowerId: string | null
  a3TimerMs: number
  rlfTimerMs: number
  lastHandoverFromTowerId: string | null
  lastHandoverToTowerId: string | null
  lastHandoverTimeMs: number | null
}

export interface TelemetryEvent {
  id: string
  timeMs: number
  type: TelemetryEventType
  fromPci: number | null
  toPci: number | null
  servingRsrpDbm: number
  neighborRsrpDbm: number | null
  sinrDb: number
  message: string
}

export interface TelemetrySample {
  timeS: number
  ueX: number
  ueY: number
  servingPci: number | null
  servingBand: BandId | null
  servingRsrpDbm: number
  neighborPci: number | null
  neighborRsrpDbm: number | null
  sinrDb: number
  throughputMbps: number
  linkState: LinkState
  event: TelemetryEventType | null
}

export function dbmToMw(dbm: number): number {
  return Math.pow(10, dbm / 10)
}

export function mwToDbm(mw: number): number {
  return 10 * Math.log10(Math.max(mw, 1e-20))
}

function orientation(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  const val = (by - ay) * (cx - bx) - (bx - ax) * (cy - by)
  if (Math.abs(val) < 1e-9) return 0
  return val > 0 ? 1 : 2
}

function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): boolean {
  return (
    px <= Math.max(ax, bx) + 1e-9 &&
    px >= Math.min(ax, bx) - 1e-9 &&
    py <= Math.max(ay, by) + 1e-9 &&
    py >= Math.min(ay, by) - 1e-9
  )
}

/**
 * Exact 2D segment-segment intersection test between segment AB and segment CD.
 */
export function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = orientation(ax, ay, bx, by, cx, cy)
  const o2 = orientation(ax, ay, bx, by, dx, dy)
  const o3 = orientation(cx, cy, dx, dy, ax, ay)
  const o4 = orientation(cx, cy, dx, dy, bx, by)

  if (o1 !== o2 && o3 !== o4) return true
  if (o1 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true
  if (o2 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true
  if (o3 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true
  if (o4 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true
  return false
}

function pointInRect(px: number, py: number, rect: Obstacle): boolean {
  return (
    px >= rect.x &&
    px <= rect.x + rect.width &&
    py >= rect.y &&
    py <= rect.y + rect.height
  )
}

/**
 * Tests whether the RF ray from (ax, ay) to (bx, by) intersects an obstacle rectangle.
 */
export function rayIntersectsObstacle(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  obstacle: Obstacle,
): boolean {
  const minX = Math.min(ax, bx)
  const maxX = Math.max(ax, bx)
  const minY = Math.min(ay, by)
  const maxY = Math.max(ay, by)

  const rx1 = obstacle.x
  const ry1 = obstacle.y
  const rx2 = obstacle.x + obstacle.width
  const ry2 = obstacle.y + obstacle.height

  // Fast AABB rejection for 60fps heatmap rendering
  if (maxX < rx1 || minX > rx2 || maxY < ry1 || minY > ry2) {
    return false
  }

  if (pointInRect(ax, ay, obstacle) || pointInRect(bx, by, obstacle)) {
    return true
  }

  return (
    segmentsIntersect(ax, ay, bx, by, rx1, ry1, rx2, ry1) ||
    segmentsIntersect(ax, ay, bx, by, rx2, ry1, rx2, ry2) ||
    segmentsIntersect(ax, ay, bx, by, rx2, ry2, rx1, ry2) ||
    segmentsIntersect(ax, ay, bx, by, rx1, ry2, rx1, ry1)
  )
}

/**
 * Computes accumulated obstacle penetration loss (dB) along the ray from a tower to point (x, y).
 */
export function computeObstacleLoss(
  tower: CellTower,
  point: Point2D,
  obstacles: readonly Obstacle[],
): { wallLossDb: number; intersectedCount: number } {
  const preset = BAND_PRESETS[tower.band]
  let wallLossDb = 0
  let intersectedCount = 0

  for (let i = 0; i < obstacles.length; i++) {
    const obs = obstacles[i]
    if (rayIntersectsObstacle(tower.x, tower.y, point.x, point.y, obs)) {
      wallLossDb += obs.attenuationDb * preset.wallLossMultiplier
      intersectedCount += 1
    }
  }

  return { wallLossDb, intersectedCount }
}

/**
 * Computes 3GPP TR 38.901 horizontal directional antenna attenuation loss (dB)
 * from a tower toward a 2D point. Returns 0 dB for omnidirectional antennas.
 */
export function computeAntennaGainLossDb(
  tower: CellTower,
  point: Point2D,
): number {
  if ((tower.antennaPattern ?? 'omni') === 'omni') {
    return 0
  }

  const dx = point.x - tower.x
  const dy = point.y - tower.y
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
    return 0
  }

  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI
  const azimuthDeg = tower.azimuthDeg ?? 0
  const theta = (((angleDeg - azimuthDeg) % 360) + 540) % 360 - 180
  const beamwidthDeg = Math.max(
    tower.beamwidthDeg ?? getDefaultBeamwidthDeg(tower.band),
    1,
  )
  const frontToBackDb = Math.max(
    tower.frontToBackDb ?? DEFAULT_FRONT_TO_BACK_DB,
    0,
  )

  return Math.min(12 * (theta / beamwidthDeg) ** 2, frontToBackDb)
}

/**
 * Estimates downlink throughput (Mbps) from DL SINR and carrier band using
 * attenuated Shannon capacity capped at the band's max spectral efficiency.
 */
export function estimateThroughputMbps(
  sinrDb: number,
  bandId: BandId,
  linkState: LinkState,
): number {
  if (linkState === 'RLF_DROP' || !Number.isFinite(sinrDb) || sinrDb < -6) {
    return 0
  }

  const preset = BAND_PRESETS[bandId]
  const linearSinr = Math.max(0, 10 ** (sinrDb / 10))
  const eff = Math.min(
    preset.maxSpectralEffBpsHz,
    preset.overheadFactor * Math.log2(1 + linearSinr),
  )

  return Math.round(preset.bandwidthMhz * eff * 10) / 10
}

/**
 * Computes log-distance path loss + wall attenuation + directional antenna loss
 * and resulting RSRP (dBm) for a single tower.
 */
export function computeTowerRsrp(
  tower: CellTower,
  point: Point2D,
  obstacles: readonly Obstacle[],
): {
  distanceM: number
  pathLossDb: number
  wallLossDb: number
  antennaLossDb: number
  intersectedObstacles: number
  rsrpDbm: number
} {
  const preset = BAND_PRESETS[tower.band]
  const dx = point.x - tower.x
  const dy = point.y - tower.y
  const distanceM = Math.hypot(dx, dy)
  const effectiveDistanceM = Math.max(distanceM, 1.0)

  const distanceLossDb =
    preset.pl0Db + 10 * preset.pathLossExponent * Math.log10(effectiveDistanceM)
  const { wallLossDb, intersectedCount } = computeObstacleLoss(
    tower,
    point,
    obstacles,
  )
  const antennaLossDb = computeAntennaGainLossDb(tower, point)

  const pathLossDb = distanceLossDb + wallLossDb
  const rsrpDbm =
    tower.txPowerDbm - preset.rsPowerOffsetDb - pathLossDb - antennaLossDb

  return {
    distanceM,
    pathLossDb,
    wallLossDb,
    antennaLossDb,
    intersectedObstacles: intersectedCount,
    rsrpDbm,
  }
}

/**
 * Computes RSRP, co-channel interference + thermal noise floor, and SINR for every tower at point (x, y).
 * Results are sorted descending by RSRP.
 */
export function measureAllCells(
  towers: readonly CellTower[],
  point: Point2D,
  obstacles: readonly Obstacle[],
): CellMeasurement[] {
  if (towers.length === 0) return []

  const raw = towers.map((tower) => {
    const calc = computeTowerRsrp(tower, point, obstacles)
    return {
      tower,
      ...calc,
      linearMw: dbmToMw(calc.rsrpDbm),
    }
  })

  // Accumulate total received linear power per frequency band for co-channel interference
  const bandPowerMw: Record<BandId, number> = {
    LTE_700: 0,
    NR_SUB6_3500: 0,
    NR_MMWAVE_28000: 0,
  }
  for (let i = 0; i < raw.length; i++) {
    bandPowerMw[raw[i].tower.band] += raw[i].linearMw
  }

  const measurements: CellMeasurement[] = raw.map((item) => {
    const preset = BAND_PRESETS[item.tower.band]
    const interferenceMw = Math.max(
      0,
      bandPowerMw[item.tower.band] - item.linearMw,
    )
    const noiseMw = dbmToMw(preset.thermalNoiseFloorDbm)
    const sinrLinear = item.linearMw / Math.max(interferenceMw + noiseMw, 1e-20)
    const sinrDb = 10 * Math.log10(Math.max(sinrLinear, 1e-12))

    return {
      towerId: item.tower.id,
      pci: item.tower.pci,
      band: item.tower.band,
      distanceM: item.distanceM,
      pathLossDb: item.pathLossDb,
      wallLossDb: item.wallLossDb,
      antennaLossDb: item.antennaLossDb,
      intersectedObstacles: item.intersectedObstacles,
      rsrpDbm: item.rsrpDbm,
      sinrDb,
    }
  })

  measurements.sort((a, b) => b.rsrpDbm - a.rsrpDbm)
  return measurements
}

export function createInitialHandoverState(
  towers: readonly CellTower[],
  startPoint: Point2D,
  obstacles: readonly Obstacle[],
  config: HandoverConfig = DEFAULT_HANDOVER_CONFIG,
): HandoverState {
  const measurements = measureAllCells(towers, startPoint, obstacles)
  const best = measurements[0] ?? null
  if (!best) {
    return {
      servingTowerId: null,
      linkState: 'RLF_DROP',
      a3CandidateTowerId: null,
      a3TimerMs: 0,
      rlfTimerMs: 0,
      lastHandoverFromTowerId: null,
      lastHandoverToTowerId: null,
      lastHandoverTimeMs: null,
    }
  }

  const inCoverage = best.rsrpDbm >= config.rlfThresholdDbm
  return {
    servingTowerId: best.towerId,
    linkState: inCoverage ? 'CONNECTED' : 'RLF_DROP',
    a3CandidateTowerId: null,
    a3TimerMs: 0,
    rlfTimerMs: 0,
    lastHandoverFromTowerId: null,
    lastHandoverToTowerId: null,
    lastHandoverTimeMs: null,
  }
}

export interface HandoverStepResult {
  nextState: HandoverState
  serving: CellMeasurement | null
  bestNeighbor: CellMeasurement | null
  event: TelemetryEvent | null
}

/**
 * Deterministic 3GPP Event A3 Handover, Ping-Pong, and RLF (T310) state machine step.
 */
export function stepHandoverMachine(
  state: HandoverState,
  measurements: readonly CellMeasurement[],
  dtMs: number,
  currentTimeMs: number,
  config: HandoverConfig = DEFAULT_HANDOVER_CONFIG,
): HandoverStepResult {
  if (measurements.length === 0) {
    return {
      nextState: {
        ...state,
        servingTowerId: null,
        linkState: 'RLF_DROP',
        a3CandidateTowerId: null,
        a3TimerMs: 0,
      },
      serving: null,
      bestNeighbor: null,
      event: null,
    }
  }

  // Ensure measurements are sorted by RSRP descending
  const sorted = [...measurements].sort((a, b) => b.rsrpDbm - a.rsrpDbm)
  const bestOverall = sorted[0]

  const findById = (id: string | null) =>
    id ? (sorted.find((m) => m.towerId === id) ?? null) : null

  let serving = findById(state.servingTowerId)
  if (!serving) {
    serving = bestOverall
    const initialConnected = serving.rsrpDbm >= config.rlfThresholdDbm
    const bestNeighbor =
      sorted.find((m) => m.towerId !== serving!.towerId) ?? null
    return {
      nextState: {
        servingTowerId: serving.towerId,
        linkState: initialConnected ? 'CONNECTED' : 'RLF_DROP',
        a3CandidateTowerId: null,
        a3TimerMs: 0,
        rlfTimerMs: 0,
        lastHandoverFromTowerId: null,
        lastHandoverToTowerId: null,
        lastHandoverTimeMs: null,
      },
      serving,
      bestNeighbor,
      event: null,
    }
  }

  // Case 1: Currently in RLF_DROP -> monitor for RRC re-establishment / recovery
  if (state.linkState === 'RLF_DROP') {
    if (bestOverall.rsrpDbm >= config.rlfThresholdDbm) {
      const prevPci = serving.pci
      const newServing = bestOverall
      const newBestNeighbor =
        sorted.find((m) => m.towerId !== newServing.towerId) ?? null
      const recoveryEvent: TelemetryEvent = {
        id: `evt-${Math.round(currentTimeMs)}-rec-${newServing.pci}`,
        timeMs: currentTimeMs,
        type: 'RECOVERY',
        fromPci: prevPci,
        toPci: newServing.pci,
        servingRsrpDbm: newServing.rsrpDbm,
        neighborRsrpDbm: newBestNeighbor?.rsrpDbm ?? null,
        sinrDb: newServing.sinrDb,
        message: `RRC Recovery on PCI-${newServing.pci} (${BAND_PRESETS[newServing.band].shortLabel}, ${newServing.rsrpDbm.toFixed(1)} dBm)`,
      }
      return {
        nextState: {
          servingTowerId: newServing.towerId,
          linkState: 'CONNECTED',
          a3CandidateTowerId: null,
          a3TimerMs: 0,
          rlfTimerMs: 0,
          lastHandoverFromTowerId: null,
          lastHandoverToTowerId: null,
          lastHandoverTimeMs: null,
        },
        serving: newServing,
        bestNeighbor: newBestNeighbor,
        event: recoveryEvent,
      }
    }

    const bestNeighbor =
      sorted.find((m) => m.towerId !== serving!.towerId) ?? null
    return {
      nextState: {
        ...state,
        a3CandidateTowerId: null,
        a3TimerMs: 0,
      },
      serving,
      bestNeighbor,
      event: null,
    }
  }

  // Case 2: CONNECTED or HO_PENDING
  const bestNeighbor =
    sorted.find((m) => m.towerId !== serving!.towerId) ?? null

  const nextRlfTimerMs =
    serving.rsrpDbm < config.rlfThresholdDbm ? state.rlfTimerMs + dtMs : 0

  // Evaluate 3GPP Event A3: Mn > Ms + Off + Hys
  const a3Threshold =
    serving.rsrpDbm + config.a3OffsetDb + config.hysteresisDb
  const a3Met = bestNeighbor !== null && bestNeighbor.rsrpDbm > a3Threshold

  if (a3Met && bestNeighbor) {
    const sameCandidate = state.a3CandidateTowerId === bestNeighbor.towerId
    const nextA3TimerMs = sameCandidate ? state.a3TimerMs + dtMs : dtMs

    if (nextA3TimerMs >= config.tttMs) {
      // Execute Handover
      const isPingPong =
        state.lastHandoverFromTowerId === bestNeighbor.towerId &&
        state.lastHandoverToTowerId === serving.towerId &&
        state.lastHandoverTimeMs !== null &&
        currentTimeMs - state.lastHandoverTimeMs <= config.pingPongWindowMs

      const eventType: TelemetryEventType = isPingPong
        ? 'PING_PONG'
        : 'HANDOVER'

      const newServing = bestNeighbor
      const newBestNeighbor =
        sorted.find((m) => m.towerId !== newServing.towerId) ?? null

      const deltaMs =
        state.lastHandoverTimeMs !== null
          ? currentTimeMs - state.lastHandoverTimeMs
          : null

      const hoEvent: TelemetryEvent = {
        id: `evt-${Math.round(currentTimeMs)}-${eventType.toLowerCase()}-${serving.pci}-${newServing.pci}`,
        timeMs: currentTimeMs,
        type: eventType,
        fromPci: serving.pci,
        toPci: newServing.pci,
        servingRsrpDbm: newServing.rsrpDbm,
        neighborRsrpDbm: serving.rsrpDbm,
        sinrDb: newServing.sinrDb,
        message: isPingPong
          ? `Ping-Pong HO PCI-${serving.pci} → PCI-${newServing.pci} (${deltaMs !== null ? (deltaMs / 1000).toFixed(2) : '?'}s return)`
          : `Event A3 HO PCI-${serving.pci} → PCI-${newServing.pci} (${newServing.rsrpDbm.toFixed(1)} dBm)`,
      }

      return {
        nextState: {
          servingTowerId: newServing.towerId,
          linkState: 'CONNECTED',
          a3CandidateTowerId: null,
          a3TimerMs: 0,
          rlfTimerMs: 0,
          lastHandoverFromTowerId: serving.towerId,
          lastHandoverToTowerId: newServing.towerId,
          lastHandoverTimeMs: currentTimeMs,
        },
        serving: newServing,
        bestNeighbor: newBestNeighbor,
        event: hoEvent,
      }
    }

    // TTT not elapsed yet -> check if T310 RLF expired first
    if (nextRlfTimerMs >= config.t310Ms) {
      const rlfEvent: TelemetryEvent = {
        id: `evt-${Math.round(currentTimeMs)}-rlf-${serving.pci}`,
        timeMs: currentTimeMs,
        type: 'RLF_CALL_DROP',
        fromPci: serving.pci,
        toPci: null,
        servingRsrpDbm: serving.rsrpDbm,
        neighborRsrpDbm: bestNeighbor.rsrpDbm,
        sinrDb: serving.sinrDb,
        message: `RLF Call Drop on PCI-${serving.pci} (${serving.rsrpDbm.toFixed(1)} dBm < ${config.rlfThresholdDbm} dBm for ${config.t310Ms} ms)`,
      }
      return {
        nextState: {
          ...state,
          linkState: 'RLF_DROP',
          a3CandidateTowerId: null,
          a3TimerMs: 0,
          rlfTimerMs: nextRlfTimerMs,
        },
        serving,
        bestNeighbor,
        event: rlfEvent,
      }
    }

    return {
      nextState: {
        ...state,
        linkState: 'HO_PENDING',
        a3CandidateTowerId: bestNeighbor.towerId,
        a3TimerMs: nextA3TimerMs,
        rlfTimerMs: nextRlfTimerMs,
      },
      serving,
      bestNeighbor,
      event: null,
    }
  }

  // A3 condition not met -> check RLF T310 expiration
  if (nextRlfTimerMs >= config.t310Ms) {
    const rlfEvent: TelemetryEvent = {
      id: `evt-${Math.round(currentTimeMs)}-rlf-${serving.pci}`,
      timeMs: currentTimeMs,
      type: 'RLF_CALL_DROP',
      fromPci: serving.pci,
      toPci: null,
      servingRsrpDbm: serving.rsrpDbm,
      neighborRsrpDbm: bestNeighbor?.rsrpDbm ?? null,
      sinrDb: serving.sinrDb,
      message: `RLF Call Drop on PCI-${serving.pci} (${serving.rsrpDbm.toFixed(1)} dBm < ${config.rlfThresholdDbm} dBm for ${config.t310Ms} ms)`,
    }
    return {
      nextState: {
        ...state,
        linkState: 'RLF_DROP',
        a3CandidateTowerId: null,
        a3TimerMs: 0,
        rlfTimerMs: nextRlfTimerMs,
      },
      serving,
      bestNeighbor,
      event: rlfEvent,
    }
  }

  return {
    nextState: {
      ...state,
      linkState: 'CONNECTED',
      a3CandidateTowerId: null,
      a3TimerMs: 0,
      rlfTimerMs: nextRlfTimerMs,
    },
    serving,
    bestNeighbor,
    event: null,
  }
}

/**
 * Interpolates a position along a polyline route for normalized progress t in [0, 1].
 */
export function sampleRoutePoint(
  route: readonly Point2D[],
  progress: number,
): Point2D {
  if (route.length === 0) return { x: 0, y: 0 }
  if (route.length === 1) return { ...route[0] }

  const clamped = Math.max(0, Math.min(1, progress))
  const segmentLengths: number[] = []
  let totalLength = 0
  for (let i = 0; i < route.length - 1; i++) {
    const len = Math.hypot(
      route[i + 1].x - route[i].x,
      route[i + 1].y - route[i].y,
    )
    segmentLengths.push(len)
    totalLength += len
  }

  if (totalLength <= 1e-6) return { ...route[0] }

  const targetDist = clamped * totalLength
  let accumulated = 0
  for (let i = 0; i < segmentLengths.length; i++) {
    const segLen = segmentLengths[i]
    if (accumulated + segLen >= targetDist || i === segmentLengths.length - 1) {
      const localT = segLen > 1e-6 ? (targetDist - accumulated) / segLen : 0
      return {
        x: route[i].x + (route[i + 1].x - route[i].x) * localT,
        y: route[i].y + (route[i + 1].y - route[i].y) * localT,
      }
    }
    accumulated += segLen
  }

  return { ...route[route.length - 1] }
}
