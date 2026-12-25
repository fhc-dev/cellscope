import { describe, expect, it } from 'vitest'
import {
  BAND_PRESETS,
  DEFAULT_HANDOVER_CONFIG,
  computeAntennaGainLossDb,
  computeTowerRsrp,
  createInitialHandoverState,
  estimateThroughputMbps,
  measureAllCells,
  rayIntersectsObstacle,
  segmentsIntersect,
  stepHandoverMachine,
  type CellMeasurement,
  type CellTower,
  type HandoverConfig,
  type HandoverState,
  type Obstacle,
} from '../rfEngine'

function makeTower(overrides: Partial<CellTower> = {}): CellTower {
  return {
    id: 'tower-1',
    pci: 101,
    label: 'PCI-101',
    x: 100,
    y: 100,
    band: 'NR_SUB6_3500',
    txPowerDbm: BAND_PRESETS.NR_SUB6_3500.defaultTxPowerDbm,
    ...overrides,
  }
}

function makeMeasurement(
  towerId: string,
  pci: number,
  rsrpDbm: number,
  sinrDb = 12,
  band: CellMeasurement['band'] = 'NR_SUB6_3500',
): CellMeasurement {
  return {
    towerId,
    pci,
    band,
    distanceM: 100,
    pathLossDb: 90,
    wallLossDb: 0,
    antennaLossDb: 0,
    intersectedObstacles: 0,
    rsrpDbm,
    sinrDb,
  }
}

describe('RF Propagation & Ray Intersection', () => {
  it('path loss increases monotonically and RSRP decreases monotonically with distance across all bands', () => {
    const bands = ['LTE_700', 'NR_SUB6_3500', 'NR_MMWAVE_28000'] as const
    const distances = [5, 25, 75, 150, 300, 600]

    for (const band of bands) {
      const tower = makeTower({
        band,
        txPowerDbm: BAND_PRESETS[band].defaultTxPowerDbm,
        x: 0,
        y: 0,
      })

      let prevPathLoss = -Infinity
      let prevRsrp = Infinity

      for (const dist of distances) {
        const res = computeTowerRsrp(tower, { x: dist, y: 0 }, [])
        expect(res.pathLossDb).toBeGreaterThan(prevPathLoss)
        expect(res.rsrpDbm).toBeLessThan(prevRsrp)
        prevPathLoss = res.pathLossDb
        prevRsrp = res.rsrpDbm
      }
    }
  })

  it('detects 2D segment and obstacle ray intersections accurately', () => {
    expect(segmentsIntersect(0, 0, 100, 0, 50, -20, 50, 20)).toBe(true)
    expect(segmentsIntersect(0, 0, 40, 0, 50, -20, 50, 20)).toBe(false)

    const building: Obstacle = {
      id: 'b1',
      label: 'Concrete Bldg',
      x: 150,
      y: 80,
      width: 60,
      height: 80,
      material: 'concrete',
      attenuationDb: 15,
    }

    // Ray straight through building
    expect(rayIntersectsObstacle(50, 120, 300, 120, building)).toBe(true)
    // Ray passing completely above building
    expect(rayIntersectsObstacle(50, 40, 300, 40, building)).toBe(false)
    // Ray stopping before building
    expect(rayIntersectsObstacle(50, 120, 140, 120, building)).toBe(false)
  })

  it('applies dramatically higher wall attenuation to 5G mmWave 28 GHz than LTE 700 MHz', () => {
    const concreteBuilding: Obstacle = {
      id: 'obs-concrete',
      label: 'Concrete Block',
      x: 160,
      y: 60,
      width: 50,
      height: 100,
      material: 'concrete',
      attenuationDb: 15,
    }
    const ue = { x: 260, y: 110 }

    const lteTower = makeTower({
      id: 'lte',
      band: 'LTE_700',
      txPowerDbm: BAND_PRESETS.LTE_700.defaultTxPowerDbm,
      x: 100,
      y: 110,
    })
    const mmwaveTower = makeTower({
      id: 'mmw',
      band: 'NR_MMWAVE_28000',
      txPowerDbm: BAND_PRESETS.NR_MMWAVE_28000.defaultTxPowerDbm,
      x: 100,
      y: 110,
    })

    const lteClear = computeTowerRsrp(lteTower, ue, [])
    const lteBlocked = computeTowerRsrp(lteTower, ue, [concreteBuilding])
    const mmwClear = computeTowerRsrp(mmwaveTower, ue, [])
    const mmwBlocked = computeTowerRsrp(mmwaveTower, ue, [concreteBuilding])

    const lteDrop = lteClear.rsrpDbm - lteBlocked.rsrpDbm
    const mmwDrop = mmwClear.rsrpDbm - mmwBlocked.rsrpDbm

    expect(lteBlocked.intersectedObstacles).toBe(1)
    expect(mmwBlocked.intersectedObstacles).toBe(1)
    expect(lteDrop).toBeCloseTo(15 * BAND_PRESETS.LTE_700.wallLossMultiplier, 5)
    expect(mmwDrop).toBeCloseTo(
      15 * BAND_PRESETS.NR_MMWAVE_28000.wallLossMultiplier,
      5,
    )
    expect(mmwDrop).toBeGreaterThan(lteDrop * 4)
  })

  it('computes co-channel interference for same-band towers and isolates inter-band towers', () => {
    const t1 = makeTower({
      id: 't1',
      pci: 101,
      x: 100,
      y: 200,
      band: 'NR_SUB6_3500',
    })
    const t2SameBand = makeTower({
      id: 't2',
      pci: 102,
      x: 300,
      y: 200,
      band: 'NR_SUB6_3500',
    })
    const t3InterBand = makeTower({
      id: 't3',
      pci: 103,
      x: 300,
      y: 200,
      band: 'LTE_700',
    })
    const midpoint = { x: 200, y: 200 }

    const single = measureAllCells([t1], midpoint, [])
    const withCoChannel = measureAllCells([t1, t2SameBand], midpoint, [])
    const withInterBand = measureAllCells([t1, t3InterBand], midpoint, [])

    const t1Single = single.find((m) => m.towerId === 't1')!
    const t1Co = withCoChannel.find((m) => m.towerId === 't1')!
    const t1Inter = withInterBand.find((m) => m.towerId === 't1')!

    // Equal-power co-channel interferer drives SINR near 0 dB (slightly below due to thermal noise)
    expect(t1Co.sinrDb).toBeLessThan(0.1)
    expect(t1Co.sinrDb).toBeGreaterThan(-1.5)
    // Inter-band tower causes zero co-channel degradation
    expect(t1Inter.sinrDb).toBeCloseTo(t1Single.sinrDb, 5)
  })
})

describe('3GPP Event A3 Handover, Ping-Pong, and RLF State Machine', () => {
  const baseConfig: HandoverConfig = {
    ...DEFAULT_HANDOVER_CONFIG,
    a3OffsetDb: 3.0,
    hysteresisDb: 1.5, // total margin = 4.5 dB
    tttMs: 300,
    rlfThresholdDbm: -110,
    t310Ms: 1000,
    pingPongWindowMs: 3000,
  }

  it('fires Event A3 handover only after neighbor exceeds serving + offset + hysteresis continuously for TTT', () => {
    let state: HandoverState = {
      servingTowerId: 't1',
      linkState: 'CONNECTED',
      a3CandidateTowerId: null,
      a3TimerMs: 0,
      rlfTimerMs: 0,
      lastHandoverFromTowerId: null,
      lastHandoverToTowerId: null,
      lastHandoverTimeMs: null,
    }

    // Neighbor is only +4.0 dB stronger (< 4.5 dB required) -> must NOT start TTT or hand over
    for (let t = 100; t <= 500; t += 100) {
      const res = stepHandoverMachine(
        state,
        [makeMeasurement('t1', 101, -90), makeMeasurement('t2', 102, -86)],
        100,
        t,
        baseConfig,
      )
      state = res.nextState
      expect(res.event).toBeNull()
      expect(state.linkState).toBe('CONNECTED')
      expect(state.servingTowerId).toBe('t1')
    }

    // Neighbor exceeds by +5.0 dB (> 4.5 dB) for 200 ms (< 300 ms TTT) -> HO_PENDING, no HO yet
    let res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -90), makeMeasurement('t2', 102, -85)],
      100,
      600,
      baseConfig,
    )
    state = res.nextState
    expect(res.event).toBeNull()
    expect(state.linkState).toBe('HO_PENDING')
    expect(state.a3TimerMs).toBe(100)

    res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -90), makeMeasurement('t2', 102, -85)],
      100,
      700,
      baseConfig,
    )
    state = res.nextState
    expect(res.event).toBeNull()
    expect(state.linkState).toBe('HO_PENDING')
    expect(state.a3TimerMs).toBe(200)

    // Brief dip breaks continuity -> TTT timer resets
    res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -90), makeMeasurement('t2', 102, -87)],
      100,
      800,
      baseConfig,
    )
    state = res.nextState
    expect(res.event).toBeNull()
    expect(state.linkState).toBe('CONNECTED')
    expect(state.a3TimerMs).toBe(0)

    // Now sustain +5.0 dB for full 300 ms -> HANDOVER fires on the 3rd 100 ms tick
    for (let i = 1; i <= 2; i++) {
      res = stepHandoverMachine(
        state,
        [makeMeasurement('t1', 101, -90), makeMeasurement('t2', 102, -85)],
        100,
        800 + i * 100,
        baseConfig,
      )
      state = res.nextState
      expect(res.event).toBeNull()
      expect(state.linkState).toBe('HO_PENDING')
    }

    res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -90), makeMeasurement('t2', 102, -85)],
      100,
      1100,
      baseConfig,
    )
    state = res.nextState
    expect(res.event).not.toBeNull()
    expect(res.event?.type).toBe('HANDOVER')
    expect(res.event?.fromPci).toBe(101)
    expect(res.event?.toPci).toBe(102)
    expect(state.servingTowerId).toBe('t2')
    expect(state.linkState).toBe('CONNECTED')
  })

  it('detects PING_PONG when handover returns to previous cell within 3 seconds', () => {
    const tightConfig: HandoverConfig = {
      ...baseConfig,
      a3OffsetDb: 1.0,
      hysteresisDb: 0.5,
      tttMs: 200,
      pingPongWindowMs: 3000,
    }

    let state: HandoverState = {
      servingTowerId: 't1',
      linkState: 'CONNECTED',
      a3CandidateTowerId: null,
      a3TimerMs: 0,
      rlfTimerMs: 0,
      lastHandoverFromTowerId: null,
      lastHandoverToTowerId: null,
      lastHandoverTimeMs: null,
    }

    // HO #1: t1 -> t2 at t = 1000 ms
    let res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -88), makeMeasurement('t2', 102, -84)],
      200,
      1000,
      tightConfig,
    )
    state = res.nextState
    expect(res.event?.type).toBe('HANDOVER')
    expect(state.servingTowerId).toBe('t2')

    // HO #2: t2 -> t1 at t = 2400 ms (1.4s later <= 3s) -> PING_PONG
    res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -83), makeMeasurement('t2', 102, -88)],
      200,
      2400,
      tightConfig,
    )
    state = res.nextState
    expect(res.event?.type).toBe('PING_PONG')
    expect(res.event?.fromPci).toBe(102)
    expect(res.event?.toPci).toBe(101)
    expect(state.servingTowerId).toBe('t1')

    // HO #3: t1 -> t2 at t = 6500 ms (4.1s later > 3s) -> normal HANDOVER
    res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 101, -89), makeMeasurement('t2', 102, -84)],
      200,
      6500,
      tightConfig,
    )
    state = res.nextState
    expect(res.event?.type).toBe('HANDOVER')
    expect(state.servingTowerId).toBe('t2')
  })

  it('triggers RLF_CALL_DROP after T310 below threshold and RECOVERY when coverage returns', () => {
    const towers = [
      makeTower({ id: 't1', pci: 301, x: 50, y: 200 }),
      makeTower({ id: 't2', pci: 302, x: 750, y: 200, band: 'LTE_700' }),
    ]
    let state = createInitialHandoverState(
      towers,
      { x: 100, y: 200 },
      [],
      baseConfig,
    )
    expect(state.linkState).toBe('CONNECTED')

    // Sustain serving RSRP at -114 dBm (< -110 dBm) for 800 ms -> no drop yet
    for (let t = 200; t <= 800; t += 200) {
      const res = stepHandoverMachine(
        state,
        [makeMeasurement('t1', 301, -114), makeMeasurement('t2', 302, -115)],
        200,
        t,
        baseConfig,
      )
      state = res.nextState
      expect(res.event).toBeNull()
      expect(state.linkState).toBe('CONNECTED')
    }

    // Tick reaches 1000 ms (T310) -> RLF_CALL_DROP
    let res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 301, -114), makeMeasurement('t2', 302, -115)],
      200,
      1000,
      baseConfig,
    )
    state = res.nextState
    expect(res.event?.type).toBe('RLF_CALL_DROP')
    expect(state.linkState).toBe('RLF_DROP')

    // Still below threshold -> remains RLF_DROP
    res = stepHandoverMachine(
      state,
      [makeMeasurement('t1', 301, -118), makeMeasurement('t2', 302, -112)],
      200,
      1200,
      baseConfig,
    )
    state = res.nextState
    expect(res.event).toBeNull()
    expect(state.linkState).toBe('RLF_DROP')

    // Distant LTE 700 cell rises above -110 dBm -> RECOVERY on PCI-302
    res = stepHandoverMachine(
      state,
      [
        makeMeasurement('t1', 301, -120, -10, 'NR_SUB6_3500'),
        makeMeasurement('t2', 302, -96, 10, 'LTE_700'),
      ],
      200,
      1400,
      baseConfig,
    )
    state = res.nextState
    expect(res.event?.type).toBe('RECOVERY')
    expect(res.event?.toPci).toBe(302)
    expect(state.linkState).toBe('CONNECTED')
    expect(state.servingTowerId).toBe('t2')
  })
})

describe('Directional Sector Antenna Pattern (3GPP TR 38.901)', () => {
  it('returns 0 dB loss for omni towers at every angle', () => {
    const omni = makeTower({ x: 200, y: 200, antennaPattern: 'omni' })
    expect(computeAntennaGainLossDb(omni, { x: 300, y: 200 })).toBe(0)
    expect(computeAntennaGainLossDb(omni, { x: 100, y: 200 })).toBe(0)
    expect(computeAntennaGainLossDb(omni, { x: 200, y: 300 })).toBe(0)
  })

  it('applies 0 dB on boresight, ~3 dB at half-beamwidth, and clamps at frontToBackDb at 180 degrees', () => {
    const sector = makeTower({
      x: 200,
      y: 200,
      band: 'NR_SUB6_3500',
      antennaPattern: 'sector',
      azimuthDeg: 0, // East (+x)
      beamwidthDeg: 120,
      frontToBackDb: 22,
    })

    // On boresight (0 deg -> +x)
    expect(computeAntennaGainLossDb(sector, { x: 350, y: 200 })).toBeCloseTo(
      0,
      5,
    )

    // At half-beamwidth (+60 deg and -60 deg) -> 12 * (60 / 120)^2 = 3.0 dB
    const halfBwRad = (60 * Math.PI) / 180
    const ptPlus = {
      x: 200 + Math.cos(halfBwRad) * 150,
      y: 200 + Math.sin(halfBwRad) * 150,
    }
    const ptMinus = {
      x: 200 + Math.cos(-halfBwRad) * 150,
      y: 200 + Math.sin(-halfBwRad) * 150,
    }
    expect(computeAntennaGainLossDb(sector, ptPlus)).toBeCloseTo(3.0, 5)
    expect(computeAntennaGainLossDb(sector, ptMinus)).toBeCloseTo(3.0, 5)

    // Directly behind antenna (180 deg -> -x) -> clamped to frontToBackDb (22 dB)
    expect(computeAntennaGainLossDb(sector, { x: 50, y: 200 })).toBeCloseTo(
      22,
      5,
    )

    // Verify RSRP directly reflects the directional back-lobe null
    const frontRsrp = computeTowerRsrp(sector, { x: 350, y: 200 }, []).rsrpDbm
    const backRsrp = computeTowerRsrp(sector, { x: 50, y: 200 }, []).rsrpDbm
    expect(frontRsrp - backRsrp).toBeCloseTo(22, 5)
  })
})

describe('SINR-Based DL Throughput Estimation', () => {
  it('returns 0 Mbps on RLF_DROP or SINR below -6 dB', () => {
    expect(estimateThroughputMbps(20, 'NR_SUB6_3500', 'RLF_DROP')).toBe(0)
    expect(estimateThroughputMbps(25, 'NR_MMWAVE_28000', 'RLF_DROP')).toBe(0)
    expect(estimateThroughputMbps(-6.1, 'NR_SUB6_3500', 'CONNECTED')).toBe(0)
    expect(estimateThroughputMbps(-10, 'LTE_700', 'CONNECTED')).toBe(0)
  })

  it('scales monotonically with SINR and caps at band max spectral efficiency', () => {
    const bands = ['LTE_700', 'NR_SUB6_3500', 'NR_MMWAVE_28000'] as const

    for (const band of bands) {
      const preset = BAND_PRESETS[band]
      const sinrs = [-5, 0, 5, 10, 15, 22]
      let prev = -1
      for (const s of sinrs) {
        const mbps = estimateThroughputMbps(s, band, 'CONNECTED')
        expect(mbps).toBeGreaterThan(prev)
        prev = mbps
      }

      // Extremely high SINR caps at bandwidthMhz * maxSpectralEffBpsHz
      const capped = estimateThroughputMbps(45, band, 'CONNECTED')
      const expectedCap =
        Math.round(preset.bandwidthMhz * preset.maxSpectralEffBpsHz * 10) / 10
      expect(capped).toBeCloseTo(expectedCap, 1)
    }
  })
})

