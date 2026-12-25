import {
  createInitialHandoverState,
  estimateThroughputMbps,
  measureAllCells,
  sampleRoutePoint,
  stepHandoverMachine,
  type CellTower,
  type HandoverConfig,
  type Obstacle,
  type Point2D,
} from './rfEngine'

export interface KpiConfigSnapshot {
  a3OffsetDb: number
  hysteresisDb: number
  tttMs: number
  rlfThresholdDbm: number
}

export interface DriveTestKpiReport {
  connectedPct: number
  meanRsrpDbm: number
  meanSinrDb: number
  meanThroughputMbps: number
  handoverCount: number
  pingPongCount: number
  pingPongRatePct: number
  rlfCount: number
  totalDropDurationS: number
  configSnapshot: KpiConfigSnapshot
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * Deterministically simulates a complete drive-test route at a fixed timestep
 * using measureAllCells + stepHandoverMachine and aggregates 3GPP KPIs.
 */
export function simulateDriveTestKpis(
  towers: readonly CellTower[],
  obstacles: readonly Obstacle[],
  route: readonly Point2D[],
  durationS: number,
  config: HandoverConfig,
  stepMs = 100,
): DriveTestKpiReport {
  const safeDurationS = Math.max(durationS, 0.1)
  const safeStepMs = Math.max(stepMs, 10)
  const totalMs = Math.round(safeDurationS * 1000)

  const startPoint = sampleRoutePoint(route, 0)
  let state = createInitialHandoverState(towers, startPoint, obstacles, config)

  let sampleCount = 0
  let connectedCount = 0
  let rlfSampleCount = 0
  let rsrpSum = 0
  let sinrSum = 0
  let throughputSum = 0
  let handoverCount = 0
  let pingPongCount = 0
  let rlfCount = 0

  for (let tMs = 0; tMs <= totalMs; tMs += safeStepMs) {
    const progress = totalMs > 0 ? tMs / totalMs : 1
    const pos = sampleRoutePoint(route, progress)
    const measurements = measureAllCells(towers, pos, obstacles)
    const dt = tMs === 0 ? 0 : safeStepMs
    const step = stepHandoverMachine(state, measurements, dt, tMs, config)
    state = step.nextState

    if (step.event) {
      if (step.event.type === 'HANDOVER') {
        handoverCount += 1
      } else if (step.event.type === 'PING_PONG') {
        handoverCount += 1
        pingPongCount += 1
      } else if (step.event.type === 'RLF_CALL_DROP') {
        rlfCount += 1
      }
    }

    const rsrpDbm = step.serving?.rsrpDbm ?? -140
    const sinrDb = step.serving?.sinrDb ?? -20
    const throughputMbps = step.serving
      ? estimateThroughputMbps(sinrDb, step.serving.band, state.linkState)
      : 0

    sampleCount += 1
    if (state.linkState === 'RLF_DROP') {
      rlfSampleCount += 1
    } else {
      connectedCount += 1
    }

    rsrpSum += rsrpDbm
    sinrSum += sinrDb
    throughputSum += throughputMbps
  }

  const denom = Math.max(sampleCount, 1)
  const connectedPct = round1((connectedCount / denom) * 100)
  const meanRsrpDbm = round1(rsrpSum / denom)
  const meanSinrDb = round1(sinrSum / denom)
  const meanThroughputMbps = round1(throughputSum / denom)
  const pingPongRatePct =
    handoverCount > 0 ? round1((pingPongCount / handoverCount) * 100) : 0
  const totalDropDurationS = round2((rlfSampleCount * safeStepMs) / 1000)

  return {
    connectedPct,
    meanRsrpDbm,
    meanSinrDb,
    meanThroughputMbps,
    handoverCount,
    pingPongCount,
    pingPongRatePct,
    rlfCount,
    totalDropDurationS,
    configSnapshot: {
      a3OffsetDb: config.a3OffsetDb,
      hysteresisDb: config.hysteresisDb,
      tttMs: config.tttMs,
      rlfThresholdDbm: config.rlfThresholdDbm,
    },
  }
}
