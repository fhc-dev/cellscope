import { describe, expect, it } from 'vitest'
import { simulateDriveTestKpis } from '../kpiEngine'
import { SCENARIOS } from '../scenarios'

describe('Drive-Test KPI Engine (simulateDriveTestKpis)', () => {
  it('computes deterministic full-route KPIs and shows Hysteresis/TTT tuning eliminates ping-pong on Scenario 2', () => {
    const scenario = SCENARIOS.find((s) => s.id === 'highway-pingpong')!

    const baseline = simulateDriveTestKpis(
      scenario.towers,
      scenario.obstacles,
      scenario.route,
      scenario.durationS,
      scenario.defaultConfig,
    )

    expect(baseline.connectedPct).toBe(100)
    expect(baseline.pingPongCount).toBeGreaterThanOrEqual(2)
    expect(baseline.pingPongRatePct).toBeGreaterThan(0)
    expect(baseline.meanThroughputMbps).toBeGreaterThan(0)
    expect(baseline.configSnapshot).toEqual({
      a3OffsetDb: scenario.defaultConfig.a3OffsetDb,
      hysteresisDb: scenario.defaultConfig.hysteresisDb,
      tttMs: scenario.defaultConfig.tttMs,
      rlfThresholdDbm: scenario.defaultConfig.rlfThresholdDbm,
    })

    // Raise Hysteresis -> ping-pongs drop to 0
    const tunedHys = simulateDriveTestKpis(
      scenario.towers,
      scenario.obstacles,
      scenario.route,
      scenario.durationS,
      { ...scenario.defaultConfig, hysteresisDb: 5.5 },
    )
    expect(tunedHys.pingPongCount).toBeLessThan(baseline.pingPongCount)
    expect(tunedHys.pingPongCount).toBe(0)
    expect(tunedHys.pingPongRatePct).toBe(0)

    // Raise TTT -> ping-pongs also drop cleanly
    const tunedTtt = simulateDriveTestKpis(
      scenario.towers,
      scenario.obstacles,
      scenario.route,
      scenario.durationS,
      { ...scenario.defaultConfig, tttMs: 960 },
    )
    expect(tunedTtt.pingPongCount).toBeLessThan(baseline.pingPongCount)
    expect(tunedTtt.pingPongCount).toBe(0)
  })

  it('captures RLF count, drop duration, and reduced connectedPct on Scenario 3', () => {
    const scenario = SCENARIOS.find((s) => s.id === 'marginal-rlf')!
    const report = simulateDriveTestKpis(
      scenario.towers,
      scenario.obstacles,
      scenario.route,
      scenario.durationS,
      scenario.defaultConfig,
    )

    expect(report.rlfCount).toBeGreaterThanOrEqual(1)
    expect(report.totalDropDurationS).toBeGreaterThanOrEqual(1.0)
    expect(report.connectedPct).toBeLessThan(100)
    expect(report.connectedPct).toBeGreaterThan(0)
  })

  it('reflects directional sector azimuth misalignment as lower mean RSRP and throughput on Scenario 1', () => {
    const scenario = SCENARIOS.find((s) => s.id === 'urban-mmwave')!
    const aligned = simulateDriveTestKpis(
      scenario.towers,
      scenario.obstacles,
      scenario.route,
      scenario.durationS,
      scenario.defaultConfig,
    )

    // Point both sector antennas 180 deg away from the boulevard
    const misalignedTowers = scenario.towers.map((t) => ({
      ...t,
      azimuthDeg: ((t.azimuthDeg ?? 0) + 180) % 360,
    }))
    const misaligned = simulateDriveTestKpis(
      misalignedTowers,
      scenario.obstacles,
      scenario.route,
      scenario.durationS,
      scenario.defaultConfig,
    )

    expect(misaligned.meanRsrpDbm).toBeLessThan(aligned.meanRsrpDbm - 8)
    expect(misaligned.meanThroughputMbps).toBeLessThan(
      aligned.meanThroughputMbps,
    )
  })
})
