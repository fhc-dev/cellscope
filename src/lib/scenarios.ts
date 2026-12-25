import {
  DEFAULT_HANDOVER_CONFIG,
  type CellTower,
  type HandoverConfig,
  type Obstacle,
  type Point2D,
} from './rfEngine'

export const WORLD_WIDTH_M = 800
export const WORLD_HEIGHT_M = 480

export interface DriveTestScenario {
  id: string
  name: string
  shortTag: string
  description: string
  durationS: number
  towers: CellTower[]
  obstacles: Obstacle[]
  route: Point2D[]
  defaultConfig: HandoverConfig
}

export const SCENARIOS: DriveTestScenario[] = [
  {
    id: 'urban-mmwave',
    name: 'Urban mmWave Shadowing',
    shortTag: '28 GHz + Sub-6',
    description:
      '28 GHz gNB with Sub-6 fallback across concrete urban blocks causing sharp shadowing and handover.',
    durationS: 16,
    towers: [
      {
        id: 'mmw-101',
        pci: 101,
        label: 'PCI-101',
        x: 185,
        y: 115,
        band: 'NR_MMWAVE_28000',
        txPowerDbm: 44,
        antennaPattern: 'sector',
        azimuthDeg: 105,
        beamwidthDeg: 65,
        frontToBackDb: 22,
      },
      {
        id: 'sub6-102',
        pci: 102,
        label: 'PCI-102',
        x: 645,
        y: 355,
        band: 'NR_SUB6_3500',
        txPowerDbm: 40,
        antennaPattern: 'sector',
        azimuthDeg: 225,
        beamwidthDeg: 120,
        frontToBackDb: 22,
      },
    ],
    obstacles: [
      {
        id: 'obs-bldg-a',
        label: 'Concrete Tower A',
        x: 245,
        y: 175,
        width: 118,
        height: 82,
        material: 'concrete',
        attenuationDb: 15,
      },
      {
        id: 'obs-bldg-b',
        label: 'Heavy Urban Block',
        x: 430,
        y: 108,
        width: 124,
        height: 112,
        material: 'heavy_urban',
        attenuationDb: 24,
      },
      {
        id: 'obs-glass-c',
        label: 'Glass Canopy',
        x: 105,
        y: 318,
        width: 100,
        height: 36,
        material: 'glass',
        attenuationDb: 6,
      },
    ],
    route: [
      { x: 95, y: 195 },
      { x: 185, y: 225 },
      { x: 265, y: 292 },
      { x: 395, y: 298 },
      { x: 545, y: 270 },
      { x: 670, y: 215 },
    ],
    defaultConfig: {
      ...DEFAULT_HANDOVER_CONFIG,
      a3OffsetDb: 3.0,
      hysteresisDb: 1.5,
      tttMs: 320,
      rlfThresholdDbm: -110,
      t310Ms: 1000,
    },
  },
  {
    id: 'highway-pingpong',
    name: 'Highway Ping-Pong Handover',
    shortTag: 'A3 Instability',
    description:
      'Overlapping 5G Sub-6 highway sectors with tight A3 offset & low hysteresis triggering repeated ping-pong handovers.',
    durationS: 14,
    towers: [
      {
        id: 'hwy-201',
        pci: 201,
        label: 'PCI-201',
        x: 260,
        y: 95,
        band: 'NR_SUB6_3500',
        txPowerDbm: 41,
        antennaPattern: 'sector',
        azimuthDeg: 65,
        beamwidthDeg: 120,
        frontToBackDb: 22,
      },
      {
        id: 'hwy-202',
        pci: 202,
        label: 'PCI-202',
        x: 540,
        y: 385,
        band: 'NR_SUB6_3500',
        txPowerDbm: 41,
        antennaPattern: 'sector',
        azimuthDeg: 245,
        beamwidthDeg: 120,
        frontToBackDb: 22,
      },
    ],
    obstacles: [
      {
        id: 'gantry-n1',
        label: 'Overpass Pier N1',
        x: 325,
        y: 175,
        width: 24,
        height: 34,
        material: 'glass',
        attenuationDb: 6,
      },
      {
        id: 'gantry-s1',
        label: 'Overpass Pier S1',
        x: 378,
        y: 270,
        width: 26,
        height: 34,
        material: 'glass',
        attenuationDb: 6,
      },
      {
        id: 'gantry-n2',
        label: 'Overpass Pier N2',
        x: 422,
        y: 175,
        width: 24,
        height: 34,
        material: 'glass',
        attenuationDb: 6,
      },
      {
        id: 'gantry-s2',
        label: 'Overpass Pier S2',
        x: 468,
        y: 270,
        width: 26,
        height: 34,
        material: 'glass',
        attenuationDb: 6,
      },
    ],
    route: [
      { x: 110, y: 240 },
      { x: 260, y: 240 },
      { x: 400, y: 240 },
      { x: 540, y: 240 },
      { x: 695, y: 240 },
    ],
    defaultConfig: {
      ...DEFAULT_HANDOVER_CONFIG,
      a3OffsetDb: 1.0,
      hysteresisDb: 0.5,
      tttMs: 160,
      rlfThresholdDbm: -110,
      t310Ms: 1000,
    },
  },
  {
    id: 'marginal-rlf',
    name: 'Marginal Coverage RLF',
    shortTag: 'T310 Drop + LTE 700',
    description:
      'UE exits a Sub-6 micro cell below -110 dBm into a shadowed valley, triggers T310 RLF call drop, then recovers on a distant LTE 700 MHz macro.',
    durationS: 18,
    towers: [
      {
        id: 'sub6-301',
        pci: 301,
        label: 'PCI-301',
        x: 88,
        y: 205,
        band: 'NR_SUB6_3500',
        txPowerDbm: 33,
        antennaPattern: 'omni',
        azimuthDeg: 25,
        beamwidthDeg: 120,
        frontToBackDb: 22,
      },
      {
        id: 'lte-302',
        pci: 302,
        label: 'PCI-302',
        x: 745,
        y: 88,
        band: 'LTE_700',
        txPowerDbm: 28,
        antennaPattern: 'sector',
        azimuthDeg: 135,
        beamwidthDeg: 120,
        frontToBackDb: 22,
      },
    ],
    obstacles: [
      {
        id: 'ridge-a',
        label: 'Urban Ridge North',
        x: 495,
        y: 165,
        width: 195,
        height: 44,
        material: 'heavy_urban',
        attenuationDb: 28,
      },
      {
        id: 'ridge-b',
        label: 'Urban Ridge South',
        x: 460,
        y: 230,
        width: 215,
        height: 44,
        material: 'heavy_urban',
        attenuationDb: 28,
      },
    ],
    route: [
      { x: 120, y: 225 },
      { x: 265, y: 295 },
      { x: 410, y: 365 },
      { x: 540, y: 405 },
      { x: 655, y: 330 },
      { x: 710, y: 185 },
    ],
    defaultConfig: {
      ...DEFAULT_HANDOVER_CONFIG,
      a3OffsetDb: 3.0,
      hysteresisDb: 1.5,
      tttMs: 320,
      rlfThresholdDbm: -110,
      t310Ms: 1000,
    },
  },
]

export function getScenarioById(id: string): DriveTestScenario {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0]
}

export function cloneScenarioData(scenario: DriveTestScenario): {
  towers: CellTower[]
  obstacles: Obstacle[]
  route: Point2D[]
  config: HandoverConfig
} {
  return {
    towers: scenario.towers.map((t) => ({ ...t })),
    obstacles: scenario.obstacles.map((o) => ({ ...o })),
    route: scenario.route.map((p) => ({ ...p })),
    config: { ...scenario.defaultConfig },
  }
}
