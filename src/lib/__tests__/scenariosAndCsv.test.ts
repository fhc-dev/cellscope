import { describe, expect, it } from 'vitest'
import {
  CSV_HEADER,
  exportTelemetryCsv,
  parseTelemetryCsv,
} from '../csvTelemetry'
import {
  createInitialHandoverState,
  estimateThroughputMbps,
  measureAllCells,
  sampleRoutePoint,
  stepHandoverMachine,
  type HandoverConfig,
  type TelemetryEvent,
  type TelemetrySample,
} from '../rfEngine'
import { SCENARIOS, type DriveTestScenario } from '../scenarios'

function simulateScenario(
  scenario: DriveTestScenario,
  configOverride?: Partial<HandoverConfig>,
  dtMs = 50,
): { samples: TelemetrySample[]; events: TelemetryEvent[] } {
  const config: HandoverConfig = {
    ...scenario.defaultConfig,
    ...configOverride,
  }
  const startPt = sampleRoutePoint(scenario.route, 0)
  let state = createInitialHandoverState(
    scenario.towers,
    startPt,
    scenario.obstacles,
    config,
  )

  const samples: TelemetrySample[] = []
  const events: TelemetryEvent[] = []
  const totalMs = scenario.durationS * 1000

  for (let tMs = 0; tMs <= totalMs; tMs += dtMs) {
    const progress = tMs / totalMs
    const pos = sampleRoutePoint(scenario.route, progress)
    const measurements = measureAllCells(
      scenario.towers,
      pos,
      scenario.obstacles,
    )
    const step = stepHandoverMachine(state, measurements, dtMs, tMs, config)
    state = step.nextState

    if (step.event) {
      events.push(step.event)
    }

    const sinrDb = step.serving?.sinrDb ?? -20
    samples.push({
      timeS: tMs / 1000,
      ueX: pos.x,
      ueY: pos.y,
      servingPci: step.serving?.pci ?? null,
      servingBand: step.serving?.band ?? null,
      servingRsrpDbm: step.serving?.rsrpDbm ?? -140,
      neighborPci: step.bestNeighbor?.pci ?? null,
      neighborRsrpDbm: step.bestNeighbor?.rsrpDbm ?? null,
      sinrDb,
      throughputMbps: step.serving
        ? estimateThroughputMbps(sinrDb, step.serving.band, state.linkState)
        : 0,
      linkState: state.linkState,
      event: step.event?.type ?? null,
    })
  }

  return { samples, events }
}

describe('Built-in Drive-Test Scenarios', () => {
  it('Scenario 1 (Urban mmWave Shadowing) starts on 28 GHz and hands over to Sub-6 behind concrete building', () => {
    const scenario = SCENARIOS.find((s) => s.id === 'urban-mmwave')!
    const { samples, events } = simulateScenario(scenario)

    expect(samples[0].servingPci).toBe(101)
    expect(events.some((e) => e.type === 'HANDOVER' && e.toPci === 102)).toBe(
      true,
    )
  })

  it('Scenario 2 (Highway Ping-Pong) triggers repeated PING_PONG events with defaults and eliminates them when Hysteresis or TTT is raised', () => {
    const scenario = SCENARIOS.find((s) => s.id === 'highway-pingpong')!
    const defaultRun = simulateScenario(scenario)
    const pingPongs = defaultRun.events.filter((e) => e.type === 'PING_PONG')
    expect(pingPongs.length).toBeGreaterThanOrEqual(2)

    // Raising Hysteresis eliminates ping-pong handovers
    const tunedHysRun = simulateScenario(scenario, { hysteresisDb: 5.5 })
    expect(
      tunedHysRun.events.filter((e) => e.type === 'PING_PONG').length,
    ).toBe(0)
    expect(
      tunedHysRun.events.filter((e) => e.type === 'HANDOVER').length,
    ).toBe(1)

    // Raising TTT also eliminates ping-pong handovers
    const tunedTttRun = simulateScenario(scenario, { tttMs: 960 })
    expect(
      tunedTttRun.events.filter((e) => e.type === 'PING_PONG').length,
    ).toBe(0)
  })

  it('Scenario 3 (Marginal Coverage RLF) triggers RLF_CALL_DROP below -110 dBm then RECOVERY on LTE 700 MHz', () => {
    const scenario = SCENARIOS.find((s) => s.id === 'marginal-rlf')!
    const { samples, events } = simulateScenario(scenario)

    expect(samples[0].servingPci).toBe(301)
    const rlfIdx = events.findIndex((e) => e.type === 'RLF_CALL_DROP')
    const recIdx = events.findIndex(
      (e) => e.type === 'RECOVERY' && e.toPci === 302,
    )
    expect(rlfIdx).toBeGreaterThanOrEqual(0)
    expect(recIdx).toBeGreaterThan(rlfIdx)
    expect(events[recIdx].timeMs - events[rlfIdx].timeMs).toBeGreaterThanOrEqual(
      1500,
    )
  })
})

describe('CSV Telemetry Export & Import', () => {
  it('exports exact schema including throughput_mbps and round-trips samples and events faithfully', () => {
    const scenario = SCENARIOS[0]
    const { samples, events } = simulateScenario(scenario, undefined, 200)

    const csv = exportTelemetryCsv(samples)
    const lines = csv.split('\n')
    expect(lines[0]).toBe(CSV_HEADER)
    expect(lines.length).toBe(samples.length + 1)

    const parsed = parseTelemetryCsv(csv)
    expect(parsed.errors).toEqual([])
    expect(parsed.samples.length).toBe(samples.length)
    expect(parsed.events.length).toBe(events.length)
    expect(parsed.samples[0].servingPci).toBe(samples[0].servingPci)
    expect(parsed.samples[0].servingRsrpDbm).toBeCloseTo(
      samples[0].servingRsrpDbm,
      1,
    )
    expect(parsed.samples[0].throughputMbps).toBeCloseTo(
      samples[0].throughputMbps,
      1,
    )
  })

  it('imports legacy v1 CSV files lacking throughput_mbps without errors', () => {
    const v1Csv = [
      'time_s,ue_x,ue_y,serving_pci,serving_rsrp_dbm,neighbor_pci,neighbor_rsrp_dbm,sinr_db,event',
      '0.000,100.00,200.00,101,-85.00,102,-102.00,14.50,',
      '1.000,150.00,200.00,101,-115.00,102,-114.00,-8.00,RLF_CALL_DROP',
    ].join('\n')

    const parsed = parseTelemetryCsv(v1Csv)
    expect(parsed.errors).toEqual([])
    expect(parsed.samples.length).toBe(2)
    expect(parsed.samples[0].throughputMbps).toBeGreaterThan(0)
    expect(parsed.samples[1].throughputMbps).toBe(0)
  })
})
