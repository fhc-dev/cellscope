import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  BAND_PRESETS,
  getDefaultBeamwidthDeg,
  measureAllCells,
  type CellMeasurement,
  type CellTower,
  type LinkState,
  type Obstacle,
  type Point2D,
} from '../lib/rfEngine'
import { WORLD_HEIGHT_M, WORLD_WIDTH_M } from '../lib/scenarios'

export type HeatmapMode = 'rsrp' | 'sinr' | 'serving' | 'off'

interface RfCanvasProps {
  towers: readonly CellTower[]
  obstacles: readonly Obstacle[]
  route: readonly Point2D[]
  uePosition: Point2D
  servingTowerId: string | null
  bestNeighborId: string | null
  measurements: readonly CellMeasurement[]
  linkState: LinkState
  rlfThresholdDbm: number
  heatmapMode: HeatmapMode
  onHeatmapModeChange: (mode: HeatmapMode) => void
  selectedTowerId: string | null
  onSelectTower: (towerId: string) => void
  onMoveTower: (towerId: string, pos: Point2D) => void
  onMoveObstacle: (obstacleId: string, x: number, y: number) => void
  onMoveUe: (pos: Point2D) => void
  isReplayMode: boolean
  replayTrail?: readonly Point2D[]
}

// 2.5x finer offscreen heatmap grid when idle/playing; coarser fallback while actively dragging geometry for 60fps
const HEATMAP_FINE_W = 400
const HEATMAP_FINE_H = 240
const HEATMAP_DRAG_W = 160
const HEATMAP_DRAG_H = 96

const COMPACT_WIDTH_THRESHOLD = 560

const SERVING_CELL_RGB: [number, number, number][] = [
  [34, 211, 238], // cyan
  [245, 158, 11], // amber
  [16, 185, 129], // green
  [96, 165, 250], // steel blue
]

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function sampleColorStops(
  tRaw: number,
  stops: readonly [number, number, number, number][],
): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw))
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i]
    const [t1, r1, g1, b1] = stops[i + 1]
    if (t >= t0 && t <= t1) {
      const local = (t - t0) / Math.max(t1 - t0, 1e-6)
      return [
        Math.round(lerp(r0, r1, local)),
        Math.round(lerp(g0, g1, local)),
        Math.round(lerp(b0, b1, local)),
      ]
    }
  }
  const last = stops[stops.length - 1]
  return [last[1], last[2], last[3]]
}

const RSRP_STOPS: [number, number, number, number][] = [
  [0.0, 45, 10, 16], // <= -120 dBm
  [0.2, 239, 68, 68], // -108 dBm (RLF red)
  [0.48, 245, 158, 11], // -91 dBm (amber)
  [0.74, 16, 185, 129], // -76 dBm (green)
  [1.0, 34, 211, 238], // >= -60 dBm (cyan)
]

const SINR_STOPS: [number, number, number, number][] = [
  [0.0, 239, 68, 68], // <= -8 dB
  [0.35, 245, 158, 11], // +3 dB
  [0.68, 16, 185, 129], // +14 dB
  [1.0, 34, 211, 238], // >= +25 dB
]

type DragTarget =
  | { kind: 'ue' }
  | { kind: 'tower'; id: string; offsetX: number; offsetY: number }
  | { kind: 'obstacle'; id: string; offsetX: number; offsetY: number }

interface ProbeInfo {
  x: number
  y: number
  rsrpDbm: number
  sinrDb: number
  pci: number | null
}

export function RfCanvas({
  towers,
  obstacles,
  route,
  uePosition,
  servingTowerId,
  bestNeighborId,
  measurements,
  linkState,
  rlfThresholdDbm,
  heatmapMode,
  onHeatmapModeChange,
  selectedTowerId,
  onSelectTower,
  onMoveTower,
  onMoveObstacle,
  onMoveUe,
  isReplayMode,
  replayTrail,
}: RfCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const offscreenRef = useRef<HTMLCanvasElement | null>(null)
  const dragRef = useRef<DragTarget | null>(null)

  const [stageSize, setStageSize] = useState({ width: 960, height: 540 })
  const [cursorStyle, setCursorStyle] = useState<string>('crosshair')
  const [probe, setProbe] = useState<ProbeInfo | null>(null)
  const [isDraggingGeometry, setIsDraggingGeometry] = useState(false)

  const isCompact = stageSize.width < COMPACT_WIDTH_THRESHOLD

  // Observe container resize for crisp HiDPI canvas scaling
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        })
      }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Compute letterboxed world-to-screen transform keeping strict 1:1 meter aspect ratio
  const viewport = useMemo(() => {
    const padX = isCompact ? 16 : 28
    const padY = isCompact ? 14 : 24
    const availW = Math.max(stageSize.width - padX * 2, 100)
    const availH = Math.max(stageSize.height - padY * 2, 80)
    const scale = Math.min(availW / WORLD_WIDTH_M, availH / WORLD_HEIGHT_M)
    const drawW = WORLD_WIDTH_M * scale
    const drawH = WORLD_HEIGHT_M * scale
    const originX = (stageSize.width - drawW) / 2
    const originY = (stageSize.height - drawH) / 2
    return { scale, drawW, drawH, originX, originY }
  }, [stageSize.width, stageSize.height, isCompact])

  const worldToScreen = useCallback(
    (wx: number, wy: number) => ({
      sx: viewport.originX + wx * viewport.scale,
      sy: viewport.originY + wy * viewport.scale,
    }),
    [viewport],
  )

  const screenToWorld = useCallback(
    (sx: number, sy: number) => ({
      x: (sx - viewport.originX) / viewport.scale,
      y: (sy - viewport.originY) / viewport.scale,
    }),
    [viewport],
  )

  // Precompute RF heatmap onto offscreen canvas whenever towers, obstacles, mode, RLF threshold, or drag state change
  useEffect(() => {
    if (heatmapMode === 'off' || towers.length === 0) return

    const gridW = isDraggingGeometry ? HEATMAP_DRAG_W : HEATMAP_FINE_W
    const gridH = isDraggingGeometry ? HEATMAP_DRAG_H : HEATMAP_FINE_H

    let off = offscreenRef.current
    if (!off) {
      off = document.createElement('canvas')
      offscreenRef.current = off
    }
    if (off.width !== gridW || off.height !== gridH) {
      off.width = gridW
      off.height = gridH
    }

    const ctx = off.getContext('2d')
    if (!ctx) return

    const imageData = ctx.createImageData(gridW, gridH)
    const data = imageData.data

    const towerIndexMap = new Map<string, number>()
    towers.forEach((t, idx) => towerIndexMap.set(t.id, idx))

    const stepX = WORLD_WIDTH_M / gridW
    const stepY = WORLD_HEIGHT_M / gridH

    for (let gy = 0; gy < gridH; gy++) {
      const wy = (gy + 0.5) * stepY
      for (let gx = 0; gx < gridW; gx++) {
        const wx = (gx + 0.5) * stepX
        const cells = measureAllCells(towers, { x: wx, y: wy }, obstacles)
        const best = cells[0]
        const offset = (gy * gridW + gx) * 4

        if (!best) {
          data[offset + 3] = 0
          continue
        }

        if (heatmapMode === 'rsrp') {
          const norm = (best.rsrpDbm - -120) / (-60 - -120)
          const [r, g, b] = sampleColorStops(norm, RSRP_STOPS)
          const alpha = best.rsrpDbm < rlfThresholdDbm ? 92 : 118
          data[offset] = r
          data[offset + 1] = g
          data[offset + 2] = b
          data[offset + 3] = alpha
        } else if (heatmapMode === 'sinr') {
          const norm = (best.sinrDb - -8) / (25 - -8)
          const [r, g, b] = sampleColorStops(norm, SINR_STOPS)
          data[offset] = r
          data[offset + 1] = g
          data[offset + 2] = b
          data[offset + 3] = 112
        } else {
          // Serving cell ownership map
          const idx = towerIndexMap.get(best.towerId) ?? 0
          const [r, g, b] = SERVING_CELL_RGB[idx % SERVING_CELL_RGB.length]
          const belowRlf = best.rsrpDbm < rlfThresholdDbm
          const strengthFactor = Math.max(
            0.25,
            Math.min(1, (best.rsrpDbm - -118) / 55),
          )
          data[offset] = belowRlf ? 239 : r
          data[offset + 1] = belowRlf ? 68 : g
          data[offset + 2] = belowRlf ? 68 : b
          data[offset + 3] = Math.round(
            belowRlf ? 48 : 42 + strengthFactor * 74,
          )
        }
      }
    }

    ctx.putImageData(imageData, 0, 0)
  }, [towers, obstacles, heatmapMode, rlfThresholdDbm, isDraggingGeometry])

  // Render full 2D hardware RF canvas
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const targetW = Math.round(stageSize.width * dpr)
    const targetH = Math.round(stageSize.height * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }

    ctx.save()
    ctx.scale(dpr, dpr)

    // Matte dark chassis background
    ctx.fillStyle = '#0b0d10'
    ctx.fillRect(0, 0, stageSize.width, stageSize.height)

    const { originX, originY, drawW, drawH, scale } = viewport

    // World field frame background
    ctx.fillStyle = '#0d1015'
    ctx.fillRect(originX, originY, drawW, drawH)

    // 1. Offscreen RF Heatmap overlay (high-quality bilinear smoothing for crisp shadow edges)
    if (heatmapMode !== 'off' && offscreenRef.current) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(originX, originY, drawW, drawH)
      ctx.clip()
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(offscreenRef.current, originX, originY, drawW, drawH)
      ctx.restore()
    }

    // 2. Crisp 1px Coordinate Grid (25m minor, 100m major)
    ctx.lineWidth = 1
    const labelStep = isCompact ? 200 : 100
    for (let x = 0; x <= WORLD_WIDTH_M; x += 25) {
      const sx = Math.round(originX + x * scale) + 0.5
      const isMajor = x % 100 === 0
      ctx.strokeStyle = isMajor
        ? 'rgba(139, 149, 165, 0.19)'
        : 'rgba(139, 149, 165, 0.07)'
      ctx.beginPath()
      ctx.moveTo(sx, originY)
      ctx.lineTo(sx, originY + drawH)
      ctx.stroke()

      if (x % labelStep === 0 && x > 0 && x < WORLD_WIDTH_M) {
        ctx.fillStyle = '#5d6776'
        ctx.font = isCompact
          ? '8.5px "JetBrains Mono", monospace'
          : '10px "JetBrains Mono", monospace'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'alphabetic'
        ctx.fillText(`${x}m`, sx, originY - 4)
      }
    }

    for (let y = 0; y <= WORLD_HEIGHT_M; y += 25) {
      const sy = Math.round(originY + y * scale) + 0.5
      const isMajor = y % 100 === 0
      ctx.strokeStyle = isMajor
        ? 'rgba(139, 149, 165, 0.19)'
        : 'rgba(139, 149, 165, 0.07)'
      ctx.beginPath()
      ctx.moveTo(originX, sy)
      ctx.lineTo(originX + drawW, sy)
      ctx.stroke()

      if (y % labelStep === 0 && y > 0 && y < WORLD_HEIGHT_M) {
        ctx.fillStyle = '#5d6776'
        ctx.font = isCompact
          ? '8.5px "JetBrains Mono", monospace'
          : '10px "JetBrains Mono", monospace'
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        ctx.fillText(`${y}`, originX - 4, sy)
      }
    }

    // World outer border
    ctx.strokeStyle = '#2a313c'
    ctx.lineWidth = 1
    ctx.strokeRect(
      Math.round(originX) + 0.5,
      Math.round(originY) + 0.5,
      Math.round(drawW),
      Math.round(drawH),
    )

    // 3. Drive-Test Route Polyline (or Imported Replay Trail)
    const activeRoute =
      isReplayMode && replayTrail && replayTrail.length > 1
        ? replayTrail
        : route

    if (activeRoute.length > 1) {
      ctx.save()
      ctx.strokeStyle = isReplayMode
        ? 'rgba(245, 158, 11, 0.7)'
        : 'rgba(230, 237, 243, 0.45)'
      ctx.lineWidth = isCompact ? 1.25 : 1.5
      ctx.setLineDash(isCompact ? [4, 3] : [5, 4])
      ctx.beginPath()
      activeRoute.forEach((pt, idx) => {
        const { sx, sy } = worldToScreen(pt.x, pt.y)
        if (idx === 0) ctx.moveTo(sx, sy)
        else ctx.lineTo(sx, sy)
      })
      ctx.stroke()
      ctx.setLineDash([])

      // Start and End route anchors
      const startPt = worldToScreen(activeRoute[0].x, activeRoute[0].y)
      const endPt = worldToScreen(
        activeRoute[activeRoute.length - 1].x,
        activeRoute[activeRoute.length - 1].y,
      )
      ctx.fillStyle = '#8b95a5'
      ctx.font = isCompact
        ? '600 7.5px "JetBrains Mono", monospace'
        : '600 9px "JetBrains Mono", monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'alphabetic'
      ctx.fillText('START', startPt.sx, startPt.sy - (isCompact ? 6 : 8))
      ctx.fillText('END', endPt.sx, endPt.sy - (isCompact ? 6 : 8))

      ctx.fillStyle = '#12161b'
      ctx.strokeStyle = '#8b95a5'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(startPt.sx, startPt.sy, isCompact ? 2.5 : 3.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()

      const endHalf = isCompact ? 2.25 : 3
      ctx.beginPath()
      ctx.rect(
        endPt.sx - endHalf,
        endPt.sy - endHalf,
        endHalf * 2,
        endHalf * 2,
      )
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }

    // 4. Obstacles (Walls / Buildings) with architectural hatch & dB labels
    obstacles.forEach((obs) => {
      const { sx, sy } = worldToScreen(obs.x, obs.y)
      const sw = obs.width * scale
      const sh = obs.height * scale

      ctx.save()
      if (obs.material === 'glass') {
        ctx.fillStyle = 'rgba(34, 211, 238, 0.10)'
        ctx.strokeStyle = 'rgba(139, 175, 195, 0.72)'
      } else if (obs.material === 'concrete') {
        ctx.fillStyle = '#191f27'
        ctx.strokeStyle = '#475364'
      } else {
        ctx.fillStyle = '#141920'
        ctx.strokeStyle = '#5a6678'
      }

      ctx.fillRect(sx, sy, sw, sh)

      // Diagonal technical hatch lines inside obstacle
      ctx.beginPath()
      ctx.rect(sx, sy, sw, sh)
      ctx.clip()
      ctx.strokeStyle =
        obs.material === 'glass'
          ? 'rgba(139, 175, 195, 0.16)'
          : 'rgba(139, 149, 165, 0.14)'
      ctx.lineWidth = 1
      const spacing = obs.material === 'heavy_urban' ? 7 : 10
      for (let d = -sh; d < sw + sh; d += spacing) {
        ctx.beginPath()
        ctx.moveTo(sx + d, sy)
        ctx.lineTo(sx + d - sh, sy + sh)
        ctx.stroke()
      }
      ctx.restore()

      // Crisp 1px obstacle perimeter
      ctx.strokeStyle =
        obs.material === 'glass'
          ? '#6f8b9c'
          : obs.material === 'concrete'
            ? '#525f72'
            : '#69778b'
      ctx.lineWidth = 1.25
      ctx.strokeRect(sx, sy, sw, sh)

      // Attenuation dB tag (scaled cleanly for compact viewports to prevent collisions)
      const cx = sx + sw / 2
      const cy = sy + sh / 2
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      const dbLabel = isCompact
        ? `-${obs.attenuationDb}dB`
        : `-${obs.attenuationDb} dB`

      if (isCompact) {
        ctx.font = '600 8px "JetBrains Mono", monospace'
        if (sw >= 32 && sh >= 14) {
          ctx.fillStyle = '#d4dce6'
          ctx.fillText(dbLabel, cx, cy)
        } else {
          // Small pier/gantry: place label on side away from route centerline
          const placeBelow = cy > originY + drawH / 2
          const labelY = placeBelow ? sy + sh + 7 : sy - 7
          ctx.fillStyle = '#9aa6b8'
          ctx.fillText(dbLabel, cx, labelY)
        }
      } else {
        ctx.font = '600 10px "JetBrains Mono", monospace'
        if (sw >= 66 && sh >= 32) {
          ctx.fillStyle = '#d4dce6'
          ctx.fillText(dbLabel, cx, cy - 6)
          ctx.font = '500 9px "Inter", sans-serif'
          ctx.fillStyle = '#8b95a5'
          const matShort =
            obs.material === 'heavy_urban'
              ? 'URBAN BLDG'
              : obs.material === 'concrete'
                ? 'CONCRETE'
                : 'GLASS'
          ctx.fillText(matShort, cx, cy + 7)
        } else {
          // Compact pill above small highway piers/barriers
          ctx.fillStyle = 'rgba(11, 13, 16, 0.85)'
          const tw = ctx.measureText(dbLabel).width + 8
          ctx.fillRect(cx - tw / 2, sy - 16, tw, 13)
          ctx.strokeStyle = '#2a313c'
          ctx.lineWidth = 1
          ctx.strokeRect(cx - tw / 2, sy - 16, tw, 13)
          ctx.fillStyle = '#b4becd'
          ctx.fillText(dbLabel, cx, sy - 9.5)
        }
      }
    })

    // 5. Live RF Beam Lines from Cell Towers to UE
    const ueScreen = worldToScreen(uePosition.x, uePosition.y)
    const measMap = new Map<string, CellMeasurement>()
    measurements.forEach((m) => measMap.set(m.towerId, m))

    towers.forEach((tower) => {
      const tScreen = worldToScreen(tower.x, tower.y)
      const meas = measMap.get(tower.id)
      const isServing = tower.id === servingTowerId
      const isBestNeighbor = tower.id === bestNeighborId

      if (!isServing && !isBestNeighbor && towers.length > 3) return

      ctx.save()
      if (isServing) {
        if (linkState === 'RLF_DROP') {
          ctx.strokeStyle = '#ef4444'
          ctx.setLineDash([4, 4])
          ctx.lineWidth = isCompact ? 1.5 : 1.75
        } else if (linkState === 'HO_PENDING') {
          ctx.strokeStyle = '#f59e0b'
          ctx.lineWidth = isCompact ? 1.6 : 2
        } else {
          ctx.strokeStyle = '#22d3ee'
          ctx.lineWidth = isCompact ? 1.6 : 2
        }
      } else {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)'
        ctx.setLineDash(isCompact ? [3, 4] : [5, 5])
        ctx.lineWidth = isCompact ? 1 : 1.25
      }

      ctx.beginPath()
      ctx.moveTo(tScreen.sx, tScreen.sy)
      ctx.lineTo(ueScreen.sx, ueScreen.sy)
      ctx.stroke()
      ctx.setLineDash([])

      // Midpoint beam RSRP readout tag
      // On compact viewports (<560px), hide secondary neighbor midpoint pills to avoid overlap;
      // show only a compact serving beam pill when the beam span is long enough to avoid UE/tower overlap.
      const beamLenPx = Math.hypot(
        ueScreen.sx - tScreen.sx,
        ueScreen.sy - tScreen.sy,
      )
      const showBeamPill =
        meas &&
        !isReplayMode &&
        (!isCompact || (isServing && beamLenPx >= 90))

      if (showBeamPill && meas) {
        const mx = (tScreen.sx + ueScreen.sx) / 2
        const my = (tScreen.sy + ueScreen.sy) / 2

        if (isCompact) {
          const beamText = `${meas.rsrpDbm.toFixed(0)} dBm`
          ctx.font = '600 8px "JetBrains Mono", monospace'
          const tw = ctx.measureText(beamText).width + 6
          const th = 13
          ctx.fillStyle = 'rgba(11, 13, 16, 0.9)'
          ctx.fillRect(mx - tw / 2, my - th / 2, tw, th)
          ctx.strokeStyle = linkState === 'RLF_DROP' ? '#ef4444' : '#22d3ee'
          ctx.lineWidth = 1
          ctx.strokeRect(mx - tw / 2, my - th / 2, tw, th)
          ctx.fillStyle = linkState === 'RLF_DROP' ? '#ef4444' : '#22d3ee'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(beamText, mx, my + 0.5)
        } else {
          const wallNote =
            meas.wallLossDb > 0.5 ? ` | -${meas.wallLossDb.toFixed(0)}dB` : ''
          const beamText = `${meas.rsrpDbm.toFixed(1)} dBm${wallNote}`
          ctx.font = '500 10px "JetBrains Mono", monospace'
          const tw = ctx.measureText(beamText).width + 10
          ctx.fillStyle = 'rgba(11, 13, 16, 0.9)'
          ctx.fillRect(mx - tw / 2, my - 9, tw, 18)
          ctx.strokeStyle = isServing
            ? linkState === 'RLF_DROP'
              ? '#ef4444'
              : '#22d3ee'
            : 'rgba(245, 158, 11, 0.5)'
          ctx.lineWidth = 1
          ctx.strokeRect(mx - tw / 2, my - 9, tw, 18)

          ctx.fillStyle = isServing
            ? linkState === 'RLF_DROP'
              ? '#ef4444'
              : '#22d3ee'
            : '#f59e0b'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(beamText, mx, my)
        }
      }
      ctx.restore()
    })

    // 6. Cell Towers (Draggable) with directional sector boresight & 3 dB beamwidth arc
    towers.forEach((tower) => {
      const { sx, sy } = worldToScreen(tower.x, tower.y)
      const isServing = tower.id === servingTowerId
      const isSelected = tower.id === selectedTowerId
      const band = BAND_PRESETS[tower.band]
      const housingR = isCompact ? 8.5 : 12

      ctx.save()

      // Directional sector 3 dB beamwidth arc + dashed boresight arrow
      if ((tower.antennaPattern ?? 'omni') === 'sector') {
        const azRad = ((tower.azimuthDeg ?? 0) * Math.PI) / 180
        const bwDeg = tower.beamwidthDeg ?? getDefaultBeamwidthDeg(tower.band)
        const halfBwRad = ((bwDeg / 2) * Math.PI) / 180
        const arcR = isCompact ? 26 : 42
        const arrowLen = isCompact ? 31 : 50
        const sectorStroke = isServing
          ? linkState === 'RLF_DROP'
            ? 'rgba(239, 68, 68, 0.55)'
            : 'rgba(34, 211, 238, 0.55)'
          : 'rgba(245, 158, 11, 0.5)'
        const sectorFill = isServing
          ? linkState === 'RLF_DROP'
            ? 'rgba(239, 68, 68, 0.08)'
            : 'rgba(34, 211, 238, 0.08)'
          : 'rgba(245, 158, 11, 0.07)'

        // Translucent 3 dB sector wedge
        ctx.fillStyle = sectorFill
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.arc(sx, sy, arcR, azRad - halfBwRad, azRad + halfBwRad)
        ctx.closePath()
        ctx.fill()

        // Crisp 3 dB beamwidth boundary lines + arc
        ctx.strokeStyle = sectorStroke
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.lineTo(
          sx + Math.cos(azRad - halfBwRad) * arcR,
          sy + Math.sin(azRad - halfBwRad) * arcR,
        )
        ctx.moveTo(sx, sy)
        ctx.lineTo(
          sx + Math.cos(azRad + halfBwRad) * arcR,
          sy + Math.sin(azRad + halfBwRad) * arcR,
        )
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(sx, sy, arcR, azRad - halfBwRad, azRad + halfBwRad)
        ctx.stroke()

        // Dashed boresight arrow
        const tipX = sx + Math.cos(azRad) * arrowLen
        const tipY = sy + Math.sin(azRad) * arrowLen
        ctx.strokeStyle = isServing ? '#22d3ee' : '#f59e0b'
        ctx.globalAlpha = 0.78
        ctx.lineWidth = 1.25
        ctx.setLineDash([3, 3])
        ctx.beginPath()
        ctx.moveTo(
          sx + Math.cos(azRad) * (housingR + 2),
          sy + Math.sin(azRad) * (housingR + 2),
        )
        ctx.lineTo(tipX, tipY)
        ctx.stroke()
        ctx.setLineDash([])

        // Geometric arrowhead at boresight tip
        const headLen = isCompact ? 4.5 : 6
        const headSpread = 0.48
        ctx.fillStyle = isServing ? '#22d3ee' : '#f59e0b'
        ctx.beginPath()
        ctx.moveTo(tipX, tipY)
        ctx.lineTo(
          tipX - Math.cos(azRad - headSpread) * headLen,
          tipY - Math.sin(azRad - headSpread) * headLen,
        )
        ctx.lineTo(
          tipX - Math.cos(azRad + headSpread) * headLen,
          tipY - Math.sin(azRad + headSpread) * headLen,
        )
        ctx.closePath()
        ctx.fill()
        ctx.globalAlpha = 1
      }

      // Selection ring
      if (isSelected) {
        ctx.strokeStyle = 'rgba(230, 237, 243, 0.7)'
        ctx.lineWidth = 1
        ctx.setLineDash([3, 2])
        ctx.beginPath()
        ctx.arc(sx, sy, isCompact ? 13 : 18, 0, Math.PI * 2)
        ctx.stroke()
        ctx.setLineDash([])
      }

      // Outer hardware housing
      ctx.fillStyle = '#12161b'
      ctx.strokeStyle = isServing
        ? linkState === 'RLF_DROP'
          ? '#ef4444'
          : '#22d3ee'
        : '#f59e0b'
      ctx.lineWidth = isServing ? (isCompact ? 1.6 : 2) : 1.4
      ctx.beginPath()
      ctx.arc(sx, sy, housingR, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()

      // Precision triangle antenna glyph
      const triTop = isCompact ? 4.2 : 6
      const triBase = isCompact ? 3.5 : 5
      ctx.strokeStyle = '#e6edf3'
      ctx.lineWidth = isCompact ? 1.2 : 1.4
      ctx.beginPath()
      ctx.moveTo(sx, sy - triTop)
      ctx.lineTo(sx - triBase, sy + triBase)
      ctx.lineTo(sx + triBase, sy + triBase)
      ctx.closePath()
      ctx.stroke()

      ctx.fillStyle = isServing ? '#22d3ee' : '#f59e0b'
      ctx.beginPath()
      ctx.arc(sx, sy - triTop, isCompact ? 1.5 : 2, 0, Math.PI * 2)
      ctx.fill()

      // Tower PCI Badge (compact "PCI-101" on narrow viewports to prevent collisions)
      const badgeLabel = isCompact
        ? `PCI-${tower.pci}`
        : `PCI-${tower.pci} · ${band.shortLabel}`
      ctx.font = isCompact
        ? '600 8.5px "JetBrains Mono", monospace'
        : '600 10px "JetBrains Mono", monospace'
      const badgePad = isCompact ? 6 : 10
      const bh = isCompact ? 13 : 17
      const bw = ctx.measureText(badgeLabel).width + badgePad

      // Flip badge above tower if near bottom of field so it never clips outside bounds
      const placeAbove = sy + housingR + bh + 6 > originY + drawH
      const rawBx = sx - bw / 2
      const bx = Math.max(
        originX + 2,
        Math.min(originX + drawW - bw - 2, rawBx),
      )
      const by = placeAbove ? sy - housingR - bh - 4 : sy + housingR + 4

      ctx.fillStyle = 'rgba(11, 13, 16, 0.94)'
      ctx.fillRect(bx, by, bw, bh)
      ctx.strokeStyle = isSelected
        ? '#e6edf3'
        : isServing
          ? 'rgba(34, 211, 238, 0.65)'
          : '#2b3340'
      ctx.lineWidth = 1
      ctx.strokeRect(bx, by, bw, bh)

      ctx.fillStyle = isServing ? '#22d3ee' : '#e6edf3'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(badgeLabel, bx + bw / 2, by + bh / 2 + 0.5)
      ctx.restore()
    })

    // 7. Draggable UE Marker
    ctx.save()
    const ueColor =
      linkState === 'RLF_DROP'
        ? '#ef4444'
        : linkState === 'HO_PENDING'
          ? '#f59e0b'
          : '#22d3ee'

    const ueReticleR = isCompact ? 7.5 : 11
    const ueCrossOut = isCompact ? 10.5 : 15
    const ueCrossIn = isCompact ? 4.5 : 7

    // Precision crosshair reticle around UE
    ctx.strokeStyle = ueColor
    ctx.lineWidth = isCompact ? 1.1 : 1.25
    ctx.beginPath()
    ctx.arc(ueScreen.sx, ueScreen.sy, ueReticleR, 0, Math.PI * 2)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(ueScreen.sx - ueCrossOut, ueScreen.sy)
    ctx.lineTo(ueScreen.sx - ueCrossIn, ueScreen.sy)
    ctx.moveTo(ueScreen.sx + ueCrossIn, ueScreen.sy)
    ctx.lineTo(ueScreen.sx + ueCrossOut, ueScreen.sy)
    ctx.moveTo(ueScreen.sx, ueScreen.sy - ueCrossOut)
    ctx.lineTo(ueScreen.sx, ueScreen.sy - ueCrossIn)
    ctx.moveTo(ueScreen.sx, ueScreen.sy + ueCrossIn)
    ctx.lineTo(ueScreen.sx, ueScreen.sy + ueCrossOut)
    ctx.stroke()

    ctx.fillStyle = ueColor
    ctx.beginPath()
    ctx.arc(ueScreen.sx, ueScreen.sy, isCompact ? 3.2 : 4.5, 0, Math.PI * 2)
    ctx.fill()

    // UE Tag (clamped & flipped cleanly below when near top edge or close beneath a tower)
    ctx.font = isCompact
      ? '700 8px "JetBrains Mono", monospace'
      : '700 10px "JetBrains Mono", monospace'
    const ueTag = isReplayMode ? 'UE [CSV]' : 'UE'
    const utw = ctx.measureText(ueTag).width + (isCompact ? 6 : 8)
    const uth = isCompact ? 12 : 15
    const towerCloseAbove =
      isCompact &&
      towers.some((t) => {
        const ts = worldToScreen(t.x, t.y)
        return (
          Math.abs(ts.sx - ueScreen.sx) < 52 &&
          ts.sy < ueScreen.sy &&
          ueScreen.sy - ts.sy < 60
        )
      })
    const ueTagBelow =
      towerCloseAbove || ueScreen.sy - ueCrossOut - uth - 4 < originY + 2
    const utx = Math.max(
      originX + 2,
      Math.min(originX + drawW - utw - 2, ueScreen.sx - utw / 2),
    )
    const uty = ueTagBelow
      ? ueScreen.sy + ueCrossOut + 3
      : ueScreen.sy - ueCrossOut - uth - 3

    ctx.fillStyle = 'rgba(11, 13, 16, 0.94)'
    ctx.fillRect(utx, uty, utw, uth)
    ctx.strokeStyle = ueColor
    ctx.lineWidth = 1
    ctx.strokeRect(utx, uty, utw, uth)
    ctx.fillStyle = '#e6edf3'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(ueTag, utx + utw / 2, uty + uth / 2 + 0.5)
    ctx.restore()

    // 8. Physical Scale Bar (100 m) in top-right of field
    const barMeters = 100
    const barPx = barMeters * scale
    const barPadX = isCompact ? 5 : 8
    const barH = isCompact ? 19 : 24
    const barX = originX + drawW - barPx - (isCompact ? 10 : 14)
    const barY = originY + (isCompact ? 14 : 20)

    ctx.save()
    ctx.fillStyle = 'rgba(11, 13, 16, 0.85)'
    ctx.fillRect(barX - barPadX, barY - (isCompact ? 9 : 12), barPx + barPadX * 2, barH)
    ctx.strokeStyle = '#222831'
    ctx.lineWidth = 1
    ctx.strokeRect(barX - barPadX, barY - (isCompact ? 9 : 12), barPx + barPadX * 2, barH)

    ctx.strokeStyle = '#e6edf3'
    ctx.lineWidth = isCompact ? 1.25 : 1.5
    ctx.beginPath()
    ctx.moveTo(barX, barY + 2)
    ctx.lineTo(barX, barY + (isCompact ? 5 : 6))
    ctx.lineTo(barX + barPx, barY + (isCompact ? 5 : 6))
    ctx.lineTo(barX + barPx, barY + 2)
    ctx.stroke()

    ctx.fillStyle = '#b4becd'
    ctx.font = isCompact
      ? '500 8.5px "JetBrains Mono", monospace'
      : '500 10px "JetBrains Mono", monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(`${barMeters} m`, barX + barPx / 2, barY)
    ctx.restore()

    ctx.restore()
  }, [
    stageSize,
    viewport,
    isCompact,
    isDraggingGeometry,
    heatmapMode,
    towers,
    obstacles,
    route,
    uePosition,
    servingTowerId,
    bestNeighborId,
    measurements,
    linkState,
    selectedTowerId,
    worldToScreen,
    isReplayMode,
    replayTrail,
  ])

  const getPointerCoords = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    return { sx, sy, world: screenToWorld(sx, sy) }
  }

  const hitTest = useCallback(
    (sx: number, sy: number): DragTarget | null => {
      // Priority 1: UE marker
      if (!isReplayMode) {
        const ueS = worldToScreen(uePosition.x, uePosition.y)
        if (Math.hypot(sx - ueS.sx, sy - ueS.sy) <= 18) {
          return { kind: 'ue' }
        }
      }

      // Priority 2: Cell Towers
      for (let i = towers.length - 1; i >= 0; i--) {
        const t = towers[i]
        const ts = worldToScreen(t.x, t.y)
        if (Math.hypot(sx - ts.sx, sy - ts.sy) <= 20) {
          const w = screenToWorld(sx, sy)
          return {
            kind: 'tower',
            id: t.id,
            offsetX: t.x - w.x,
            offsetY: t.y - w.y,
          }
        }
      }

      // Priority 3: Obstacles
      const w = screenToWorld(sx, sy)
      for (let i = obstacles.length - 1; i >= 0; i--) {
        const o = obstacles[i]
        if (
          w.x >= o.x &&
          w.x <= o.x + o.width &&
          w.y >= o.y &&
          w.y <= o.y + o.height
        ) {
          return {
            kind: 'obstacle',
            id: o.id,
            offsetX: o.x - w.x,
            offsetY: o.y - w.y,
          }
        }
      }

      return null
    },
    [
      isReplayMode,
      uePosition,
      towers,
      obstacles,
      worldToScreen,
      screenToWorld,
    ],
  )

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { sx, sy } = getPointerCoords(e)
    const target = hitTest(sx, sy)
    if (!target) return

    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = target
    setCursorStyle('grabbing')

    if (target.kind === 'tower' || target.kind === 'obstacle') {
      setIsDraggingGeometry(true)
    }

    if (target.kind === 'tower') {
      onSelectTower(target.id)
    }
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { sx, sy, world } = getPointerCoords(e)

    // Update live RF cursor probe
    if (
      world.x >= 0 &&
      world.x <= WORLD_WIDTH_M &&
      world.y >= 0 &&
      world.y <= WORLD_HEIGHT_M
    ) {
      const cells = measureAllCells(towers, world, obstacles)
      const best = cells[0]
      if (best) {
        setProbe({
          x: world.x,
          y: world.y,
          rsrpDbm: best.rsrpDbm,
          sinrDb: best.sinrDb,
          pci: best.pci,
        })
      }
    } else {
      setProbe(null)
    }

    const drag = dragRef.current
    if (!drag) {
      const hover = hitTest(sx, sy)
      setCursorStyle(hover ? 'grab' : 'crosshair')
      return
    }

    if (drag.kind === 'ue') {
      onMoveUe({
        x: Math.max(8, Math.min(WORLD_WIDTH_M - 8, world.x)),
        y: Math.max(8, Math.min(WORLD_HEIGHT_M - 8, world.y)),
      })
    } else if (drag.kind === 'tower') {
      onMoveTower(drag.id, {
        x: Math.max(12, Math.min(WORLD_WIDTH_M - 12, world.x + drag.offsetX)),
        y: Math.max(12, Math.min(WORLD_HEIGHT_M - 12, world.y + drag.offsetY)),
      })
    } else if (drag.kind === 'obstacle') {
      const obs = obstacles.find((o) => o.id === drag.id)
      if (!obs) return
      const nx = Math.max(
        0,
        Math.min(WORLD_WIDTH_M - obs.width, world.x + drag.offsetX),
      )
      const ny = Math.max(
        0,
        Math.min(WORLD_HEIGHT_M - obs.height, world.y + drag.offsetY),
      )
      onMoveObstacle(drag.id, nx, ny)
    }
  }

  const endDrag = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) {
      dragRef.current = null
      setIsDraggingGeometry(false)
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      setCursorStyle('grab')
    }
  }

  const handlePointerLeave = () => {
    setProbe(null)
    if (!dragRef.current) {
      setCursorStyle('crosshair')
    }
  }

  const heatmapModes: { id: HeatmapMode; label: string }[] = [
    { id: 'rsrp', label: 'RSRP' },
    { id: 'sinr', label: 'SINR' },
    { id: 'serving', label: 'Serving Cell' },
    { id: 'off', label: 'Off' },
  ]

  return (
    <section className="canvas-panel" aria-label="2D RF Coverage Field">
      <div className="canvas-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="field-label-inline">Overlay</span>
          <div className="segmented-group" role="group" aria-label="Heatmap Overlay">
            {heatmapModes.map((m) => (
              <button
                key={m.id}
                type="button"
                id={`heatmap-btn-${m.id}`}
                className={`seg-btn ${heatmapMode === m.id ? 'seg-btn--active' : ''}`}
                onClick={() => onHeatmapModeChange(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="canvas-meta-right">
          {probe ? (
            <div className="probe-readout">
              <span>
                PROBE ({probe.x.toFixed(0)}, {probe.y.toFixed(0)})m
              </span>
              <span>·</span>
              <span className="val-cyan">{probe.rsrpDbm.toFixed(1)} dBm</span>
              <span>·</span>
              <span>SINR {probe.sinrDb.toFixed(1)} dB</span>
              {probe.pci !== null && (
                <>
                  <span>·</span>
                  <span>PCI-{probe.pci}</span>
                </>
              )}
            </div>
          ) : (
            <div className="probe-readout">
              <span>FIELD {WORLD_WIDTH_M}×{WORLD_HEIGHT_M} m</span>
            </div>
          )}
        </div>
      </div>

      <div className="canvas-stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          className="rf-canvas"
          style={{ cursor: cursorStyle }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={handlePointerLeave}
        />

        <div className="canvas-hint">
          Drag towers, walls, or UE directly on field
        </div>
      </div>

      {heatmapMode === 'rsrp' && (
        <div className="canvas-legend">
          <span className="legend-title">RSRP</span>
          <div className="legend-gradient legend-gradient--rsrp" />
          <div className="legend-ticks">
            <span>-120</span>
            <span>-90</span>
            <span>-60 dBm</span>
          </div>
        </div>
      )}

      {heatmapMode === 'sinr' && (
        <div className="canvas-legend">
          <span className="legend-title">SINR</span>
          <div className="legend-gradient legend-gradient--sinr" />
          <div className="legend-ticks">
            <span>-8</span>
            <span>+8</span>
            <span>+25 dB</span>
          </div>
        </div>
      )}

      {heatmapMode === 'serving' && (
        <div className="canvas-legend">
          <span className="legend-title">Dominant Cell</span>
          <div className="legend-ticks">
            {towers.map((t, i) => {
              const [r, g, b] = SERVING_CELL_RGB[i % SERVING_CELL_RGB.length]
              return (
                <span
                  key={t.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      background: `rgb(${r}, ${g}, ${b})`,
                      display: 'inline-block',
                    }}
                  />
                  PCI-{t.pci}
                </span>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
