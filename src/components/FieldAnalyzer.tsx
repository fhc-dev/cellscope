import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  exportFieldLogToGNetTrackTsv,
  type FieldDriveLog,
  type FieldSample,
} from '../lib/fieldLogParser'
import { getFaultGuidance } from '../lib/faultGuidance'
import { simulateFaultFix } from '../lib/fixSimulator'
import {
  buildDiagnosticJsonReport,
  buildDiagnosticMarkdownReport,
  buildReportFilename,
  buildReportSummaryFromLog,
} from '../lib/reportExport'
import {
  analyzeFieldDriveLog,
  type FieldAnalysisResult,
  type RfFaultEvent,
  type RfFaultType,
} from '../lib/rfDiagnostics'
import {
  createRfLogWorkerClient,
  type RfLogExecutionMode,
  type RfLogWorkerClient,
} from '../lib/rfLogWorkerClient'
import {
  SAMPLE_FIELD_TRACES,
  getSampleFieldTraceById,
} from '../lib/sampleFieldLogs'
import type { UrlMetric } from '../lib/urlState'

type MapMetric = UrlMetric
type FaultFilter = 'all' | RfFaultType

export interface FieldViewUrlState {
  metric: MapMetric
  fault: string | null
  sample: number
}

export interface FieldAnalyzerProps {
  initialMetric?: MapMetric
  initialFault?: string | null
  initialSample?: number | null
  onViewStateChange?: (state: FieldViewUrlState) => void
}

interface UploadedAnalysisState {
  log: FieldDriveLog
  analysis: FieldAnalysisResult
  durationMs: number
  mode: RfLogExecutionMode
}

const PCI_PALETTE = [
  '#0284c7', // deep sky
  '#059669', // emerald
  '#d97706', // amber
  '#7c3aed', // slate indigo (only for distinct PCI categorical differentiation)
  '#db2777', // crimson rose
  '#0f766e', // teal
  '#4f46e5', // cobalt
  '#b45309', // ochre
]

function getPciColor(pci: number, uniquePcis: readonly number[]): string {
  const idx = uniquePcis.indexOf(pci)
  return PCI_PALETTE[(idx >= 0 ? idx : Math.abs(pci)) % PCI_PALETTE.length]
}

// High-contrast editorial colors tuned for crisp legibility on daylight CartoDB Positron tiles
function getMetricColor(
  sample: FieldSample,
  metric: MapMetric,
  uniquePcis: readonly number[],
): string {
  if (metric === 'pci') {
    return getPciColor(sample.pci, uniquePcis)
  }
  if (metric === 'rsrp') {
    if (sample.rsrpDbm >= -85) return '#0891b2' // strong cyan-teal
    if (sample.rsrpDbm >= -98) return '#059669' // good green
    if (sample.rsrpDbm >= -110) return '#d97706' // marginal amber
    return '#dc2626' // poor / RLF red
  }
  if (metric === 'sinr') {
    const s = sample.sinrDb
    if (s === null) return '#64748b'
    if (s >= 15) return '#0891b2'
    if (s >= 6) return '#059669'
    if (s >= 0) return '#d97706'
    return '#dc2626'
  }
  // dl Mbps
  const dl = sample.dlMbps
  if (dl === null) return '#64748b'
  if (dl >= 220) return '#0891b2'
  if (dl >= 90) return '#059669'
  if (dl >= 25) return '#d97706'
  return '#dc2626'
}

function faultShortCode(type: RfFaultType): string {
  switch (type) {
    case 'COVERAGE_HOLE':
      return 'CH'
    case 'PILOT_POLLUTION':
      return 'PP'
    case 'PING_PONG':
      return 'HO⇄'
    case 'TOO_LATE_HO':
      return 'TL'
  }
}

function triggerTextDownload(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

const DOWNSAMPLE_THRESHOLD = 1500
const MAX_RENDERED_MARKERS = 1200
const EAGER_TOOLTIP_THRESHOLD = 1000

function buildSampleTooltipHtml(s: FieldSample): string {
  return `<div class="leaflet-rf-tip"><strong>t=${s.timeS.toFixed(0)}s · PCI-${s.pci}</strong><br/>RSRP ${s.rsrpDbm.toFixed(1)} dBm${s.sinrDb !== null ? ` · SINR ${s.sinrDb.toFixed(1)} dB` : ''}${s.dlMbps !== null ? ` · ${s.dlMbps.toFixed(1)} Mbps` : ''}</div>`
}

function resolveInitialFault(
  faults: readonly RfFaultEvent[],
  requestedFault: string | null | undefined,
): RfFaultEvent | null {
  if (!requestedFault) return null
  const byId = faults.find((f) => f.id === requestedFault)
  if (byId) return byId
  if (/^\d+$/.test(requestedFault)) {
    const idx = Number.parseInt(requestedFault, 10)
    return faults[idx] ?? null
  }
  return null
}

function formatParseDurationMs(ms: number): string {
  if (ms < 1) return `${ms.toFixed(1)} ms`
  return `${Math.round(ms)} ms`
}

export function FieldAnalyzer({
  initialMetric,
  initialFault,
  initialSample,
  onViewStateChange,
}: FieldAnalyzerProps = {}) {
  const initialHydration = useMemo(() => {
    const defaultLog = SAMPLE_FIELD_TRACES[0].log
    const defaultAnalysis = analyzeFieldDriveLog(defaultLog)
    const matchedFault = resolveInitialFault(
      defaultAnalysis.faults,
      initialFault,
    )
    const maxIdx = Math.max(0, defaultLog.samples.length - 1)
    let sampleIdx = 0
    if (typeof initialSample === 'number' && Number.isInteger(initialSample)) {
      sampleIdx = Math.max(0, Math.min(maxIdx, initialSample))
    } else if (matchedFault) {
      sampleIdx = Math.max(0, Math.min(maxIdx, matchedFault.startIdx))
    }
    return {
      fault: matchedFault,
      faultId: matchedFault?.id ?? null,
      sampleIdx,
    }
  }, [initialFault, initialSample])

  const [selectedSampleId, setSelectedSampleId] = useState<string>(
    SAMPLE_FIELD_TRACES[0].id,
  )
  const [uploadedResult, setUploadedResult] =
    useState<UploadedAnalysisState | null>(null)
  const [isParsingLog, setIsParsingLog] = useState(false)
  const [parsingFileName, setParsingFileName] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [isDragOver, setIsDragOver] = useState(false)

  const [mapMetric, setMapMetric] = useState<MapMetric>(initialMetric ?? 'rsrp')
  const [faultFilter, setFaultFilter] = useState<FaultFilter>('all')
  const [selectedIdx, setSelectedIdx] = useState<number>(
    initialHydration.sampleIdx,
  )
  const [selectedFaultId, setSelectedFaultId] = useState<string | null>(
    initialHydration.faultId,
  )
  const [simulatedFaultIds, setSimulatedFaultIds] = useState<
    Record<string, boolean>
  >({})

  const [isPlaying, setIsPlaying] = useState(false)
  const [playSpeed, setPlaySpeed] = useState<number>(2)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const workerClientRef = useRef<RfLogWorkerClient | null>(null)
  const uploadSeqRef = useRef(0)
  const pendingInitialFaultPanRef = useRef<RfFaultEvent | null>(
    initialHydration.fault,
  )

  const mapContainerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const canvasRendererRef = useRef<L.Canvas | null>(null)
  const routeLayerRef = useRef<L.LayerGroup | null>(null)
  const faultLayerRef = useRef<L.LayerGroup | null>(null)
  const cursorMarkerRef = useRef<L.CircleMarker | null>(null)

  const chartWrapRef = useRef<HTMLDivElement | null>(null)
  const chartCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const isScrubbingRef = useRef(false)
  const [chartSize, setChartSize] = useState({ width: 760, height: 156 })

  // Lazily create & cleanly dispose the Web Worker client with component lifecycle
  useEffect(() => {
    const client = createRfLogWorkerClient()
    workerClientRef.current = client
    return () => {
      client.dispose()
      workerClientRef.current = null
    }
  }, [])

  const uploadedLog = uploadedResult?.log ?? null

  const activeLog: FieldDriveLog = useMemo(() => {
    if (uploadedLog) return uploadedLog
    return getSampleFieldTraceById(selectedSampleId).log
  }, [uploadedLog, selectedSampleId])

  // Diagnostics ALWAYS run on 100% of raw samples (in Web Worker for uploads, memoized for built-in presets)
  const analysis = useMemo(() => {
    if (uploadedResult) return uploadedResult.analysis
    return analyzeFieldDriveLog(activeLog)
  }, [uploadedResult, activeLog])
  const { samples } = activeLog
  const { kpis, faults } = analysis

  const isDisplayDownsampled = samples.length > DOWNSAMPLE_THRESHOLD
  const markerStride = isDisplayDownsampled
    ? Math.ceil(samples.length / MAX_RENDERED_MARKERS)
    : 1

  const safeIdx =
    samples.length > 0 ? Math.max(0, Math.min(samples.length - 1, selectedIdx)) : 0
  const activeSample: FieldSample | null = samples[safeIdx] ?? null

  const filteredFaults = useMemo(() => {
    if (faultFilter === 'all') return faults
    return faults.filter((f) => f.type === faultFilter)
  }, [faults, faultFilter])

  const activeFault: RfFaultEvent | null = useMemo(() => {
    if (!selectedFaultId) return null
    return faults.find((f) => f.id === selectedFaultId) ?? null
  }, [faults, selectedFaultId])

  // Report lightweight shareable view state up to App for debounced URL query syncing
  useEffect(() => {
    if (!onViewStateChange) return
    onViewStateChange({
      metric: mapMetric,
      fault: uploadedLog ? null : selectedFaultId,
      sample: safeIdx,
    })
  }, [mapMetric, uploadedLog, selectedFaultId, safeIdx, onViewStateChange])

  const fitMapToLog = useCallback((log: FieldDriveLog) => {
    const map = mapRef.current
    if (!map || log.samples.length === 0) return
    const bounds = L.latLngBounds(
      log.samples.map((s) => [s.lat, s.lon] as [number, number]),
    )
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 17 })
    }
  }, [])

  // Initialize Leaflet map once with preferCanvas + shared L.canvas({ padding: 0.5 }) renderer
  useEffect(() => {
    const el = mapContainerRef.current
    if (!el || mapRef.current) return

    const canvasRenderer = L.canvas({ padding: 0.5 })
    canvasRendererRef.current = canvasRenderer

    const map = L.map(el, {
      center: [37.785, -122.4],
      zoom: 15,
      zoomControl: true,
      preferCanvas: true,
      renderer: canvasRenderer,
    })

    // Keyless OpenStreetMap tiles styled into a crisp daylight-editorial Positron look via .leaflet-tile-pane CSS filter
    // (CARTO basemaps.cartocdn.com began enforcing API keys in Aug 2026)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map)

    routeLayerRef.current = L.layerGroup().addTo(map)
    faultLayerRef.current = L.layerGroup().addTo(map)

    const cursor = L.circleMarker([37.785, -122.4], {
      renderer: canvasRenderer,
      radius: 8,
      color: '#0b0d10',
      weight: 2.5,
      fillColor: '#22d3ee',
      fillOpacity: 1,
    }).addTo(map)
    cursorMarkerRef.current = cursor

    mapRef.current = map

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize()
    })
    resizeObserver.observe(el)

    return () => {
      resizeObserver.disconnect()
      map.remove()
      mapRef.current = null
      canvasRendererRef.current = null
      routeLayerRef.current = null
      faultLayerRef.current = null
      cursorMarkerRef.current = null
    }
  }, [])

  // Re-fit map bounds whenever activeLog changes (or focus deep-linked fault on initial mount)
  useEffect(() => {
    fitMapToLog(activeLog)
    const initialFaultTarget = pendingInitialFaultPanRef.current
    if (initialFaultTarget && mapRef.current) {
      pendingInitialFaultPanRef.current = null
      mapRef.current.setView(
        [initialFaultTarget.lat, initialFaultTarget.lon],
        16,
        { animate: false },
      )
    }
  }, [activeLog, fitMapToLog])

  // Render color-coded GPS route segments + clickable sample dots on shared Canvas renderer
  useEffect(() => {
    const group = routeLayerRef.current
    const renderer = canvasRendererRef.current
    if (!group || !renderer) return
    group.clearLayers()
    if (samples.length === 0) return

    const uniquePcis = activeLog.summary.uniquePcis
    const lineStride =
      samples.length > 4000 ? Math.ceil(samples.length / 4000) : 1

    // Subtle dark editorial casing under the colored segments for high contrast on Positron tiles
    const casingCoords: [number, number][] = []
    for (let i = 0; i < samples.length; i += lineStride) {
      casingCoords.push([samples[i].lat, samples[i].lon])
    }
    if ((samples.length - 1) % lineStride !== 0) {
      const last = samples[samples.length - 1]
      casingCoords.push([last.lat, last.lon])
    }

    L.polyline(casingCoords, {
      renderer,
      color: '#0f172a',
      weight: 6,
      opacity: 0.22,
      interactive: false,
    }).addTo(group)

    // Batch consecutive same-color route segments into contiguous polylines for fast canvas rendering
    if (samples.length > 1) {
      let runColor = getMetricColor(samples[1], mapMetric, uniquePcis)
      let runCoords: [number, number][] = [[samples[0].lat, samples[0].lon]]

      for (let i = lineStride; i < samples.length; i += lineStride) {
        const curr = samples[i]
        const col = getMetricColor(curr, mapMetric, uniquePcis)
        if (col === runColor) {
          runCoords.push([curr.lat, curr.lon])
        } else {
          if (runCoords.length >= 2) {
            L.polyline(runCoords, {
              renderer,
              color: runColor,
              weight: 4,
              opacity: 0.92,
              interactive: false,
            }).addTo(group)
          }
          const prevPt = runCoords[runCoords.length - 1]
          runColor = col
          runCoords = [prevPt, [curr.lat, curr.lon]]
        }
      }
      const last = samples[samples.length - 1]
      const lastPt = runCoords[runCoords.length - 1]
      if (lastPt[0] !== last.lat || lastPt[1] !== last.lon) {
        runCoords.push([last.lat, last.lon])
      }
      if (runCoords.length >= 2) {
        L.polyline(runCoords, {
          renderer,
          color: runColor,
          weight: 4,
          opacity: 0.92,
          interactive: false,
        }).addTo(group)
      }
    }

    // Interactive sample breadcrumb dots using adaptive stride (<= 1,200 markers on large logs)
    // Avoid eager tooltip allocation when samples.length > 1000; bind lazily on first hover
    const useLazyTooltips = samples.length > EAGER_TOOLTIP_THRESHOLD
    const dotRadius = isDisplayDownsampled ? 3.5 : 4.5

    const addSampleDot = (s: FieldSample) => {
      const col = getMetricColor(s, mapMetric, uniquePcis)
      const dot = L.circleMarker([s.lat, s.lon], {
        renderer,
        radius: dotRadius,
        color: '#ffffff',
        weight: 1,
        fillColor: col,
        fillOpacity: 0.95,
      })

      if (useLazyTooltips) {
        dot.on('mouseover', () => {
          if (!dot.getTooltip()) {
            dot.bindTooltip(buildSampleTooltipHtml(s), {
              direction: 'top',
              offset: [0, -6],
            })
            dot.openTooltip()
          }
        })
      } else {
        dot.bindTooltip(buildSampleTooltipHtml(s), {
          direction: 'top',
          offset: [0, -6],
        })
      }

      dot.on('click', () => {
        setIsPlaying(false)
        setSelectedIdx(s.index)
      })
      dot.addTo(group)
    }

    for (let i = 0; i < samples.length; i += markerStride) {
      addSampleDot(samples[i])
    }
    if (samples.length > 1 && (samples.length - 1) % markerStride !== 0) {
      addSampleDot(samples[samples.length - 1])
    }
  }, [
    samples,
    activeLog.summary.uniquePcis,
    mapMetric,
    isDisplayDownsampled,
    markerStride,
  ])

  // Render clickable RF Fault markers on the Leaflet map
  useEffect(() => {
    const group = faultLayerRef.current
    if (!group) return
    group.clearLayers()

    filteredFaults.forEach((fault) => {
      const isSelected = fault.id === selectedFaultId
      const icon = L.divIcon({
        className: 'rf-fault-marker-wrap',
        html: `<div class="rf-fault-pin rf-fault-pin--${fault.severity} ${isSelected ? 'rf-fault-pin--selected' : ''}">${faultShortCode(fault.type)}</div>`,
        iconSize: [28, 22],
        iconAnchor: [14, 11],
      })
      const marker = L.marker([fault.lat, fault.lon], {
        icon,
        zIndexOffset: isSelected ? 600 : 400,
      })
      marker.bindTooltip(
        `<div class="leaflet-rf-tip"><strong>${fault.label}</strong> (t=${fault.startTime.toFixed(0)}s)<br/>PCI-${fault.servingPci} · ${fault.severity.toUpperCase()}</div>`,
        { direction: 'top', offset: [0, -10] },
      )
      marker.on('click', () => {
        setIsPlaying(false)
        setSelectedFaultId(fault.id)
        setSelectedIdx(fault.startIdx)
        mapRef.current?.panTo([fault.lat, fault.lon], { animate: true })
      })
      marker.addTo(group)
    })
  }, [filteredFaults, selectedFaultId])

  // Update synchronized live scrub marker position on map
  useEffect(() => {
    const cursor = cursorMarkerRef.current
    if (!cursor || !activeSample) return
    cursor.setLatLng([activeSample.lat, activeSample.lon])
    cursor.bringToFront()
  }, [activeSample])

  // Playback timer loop
  useEffect(() => {
    if (!isPlaying || samples.length <= 1) return
    const intervalMs = Math.max(80, Math.round(500 / playSpeed))
    const id = window.setInterval(() => {
      setSelectedIdx((prev) => {
        if (prev >= samples.length - 1) {
          setIsPlaying(false)
          return prev
        }
        return prev + 1
      })
    }, intervalMs)
    return () => window.clearInterval(id)
  }, [isPlaying, playSpeed, samples.length])

  // Observe synchronized bottom chart container size
  useEffect(() => {
    const el = chartWrapRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setChartSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        })
      }
    }
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Render synchronized RSRP + SINR time-series oscilloscope with shaded fault spans
  const padLeft = 42
  const padRight = 38
  const padTop = 14
  const padBottom = 20
  const plotW = Math.max(chartSize.width - padLeft - padRight, 60)
  const plotH = Math.max(chartSize.height - padTop - padBottom, 40)

  useEffect(() => {
    const canvas = chartCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const targetW = Math.round(chartSize.width * dpr)
    const targetH = Math.round(chartSize.height * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }

    ctx.save()
    ctx.scale(dpr, dpr)

    ctx.fillStyle = '#0b0d10'
    ctx.fillRect(0, 0, chartSize.width, chartSize.height)
    ctx.fillStyle = '#0d1015'
    ctx.fillRect(padLeft, padTop, plotW, plotH)

    const maxIdx = Math.max(samples.length - 1, 1)
    const idxToX = (idx: number) => padLeft + (idx / maxIdx) * plotW
    const rsrpToY = (dbm: number) => {
      const clamped = Math.max(-125, Math.min(-65, dbm))
      return padTop + (1 - (clamped - -125) / (-65 - -125)) * plotH
    }
    const sinrToY = (db: number) => {
      const clamped = Math.max(-10, Math.min(25, db))
      return padTop + (1 - (clamped - -10) / (25 - -10)) * plotH
    }

    // Horizontal graticule (left RSRP, right SINR)
    const rsrpTicks = [-70, -90, -110, -125]
    ctx.font = '10px "JetBrains Mono", monospace'
    ctx.textBaseline = 'middle'
    rsrpTicks.forEach((dbm) => {
      const y = Math.round(rsrpToY(dbm)) + 0.5
      ctx.strokeStyle = 'rgba(139, 149, 165, 0.13)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(padLeft, y)
      ctx.lineTo(padLeft + plotW, y)
      ctx.stroke()

      ctx.fillStyle = '#22d3ee'
      ctx.textAlign = 'right'
      ctx.fillText(`${dbm}`, padLeft - 5, y)
    })

    const sinrTicks = [20, 10, 0, -10]
    sinrTicks.forEach((db) => {
      const y = Math.round(sinrToY(db)) + 0.5
      ctx.fillStyle = '#f59e0b'
      ctx.textAlign = 'left'
      ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padLeft + plotW + 5, y)
    })

    // Vertical time ticks
    if (samples.length > 1) {
      const tickCount = 6
      for (let k = 0; k <= tickCount; k++) {
        const idx = Math.round((k / tickCount) * maxIdx)
        const x = Math.round(idxToX(idx)) + 0.5
        ctx.strokeStyle = 'rgba(139, 149, 165, 0.1)'
        ctx.beginPath()
        ctx.moveTo(x, padTop)
        ctx.lineTo(x, padTop + plotH)
        ctx.stroke()

        ctx.fillStyle = '#6f7b8c'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.fillText(`${samples[idx].timeS.toFixed(0)}s`, x, padTop + plotH + 4)
      }
    }

    ctx.strokeStyle = '#222831'
    ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW, plotH)

    // Clip shaded spans and traces inside plot box
    ctx.save()
    ctx.beginPath()
    ctx.rect(padLeft, padTop, plotW, plotH)
    ctx.clip()

    // Shaded fault spans
    filteredFaults.forEach((fault) => {
      const x1 = idxToX(fault.startIdx)
      const x2 = Math.max(x1 + 6, idxToX(fault.endIdx))
      const isCrit = fault.severity === 'critical'
      const isSel = fault.id === selectedFaultId

      ctx.fillStyle = isCrit
        ? isSel
          ? 'rgba(239, 68, 68, 0.28)'
          : 'rgba(239, 68, 68, 0.15)'
        : isSel
          ? 'rgba(245, 158, 11, 0.28)'
          : 'rgba(245, 158, 11, 0.14)'
      ctx.fillRect(x1, padTop, x2 - x1, plotH)

      ctx.strokeStyle = isCrit ? 'rgba(239, 68, 68, 0.7)' : 'rgba(245, 158, 11, 0.7)'
      ctx.lineWidth = isSel ? 1.5 : 1
      ctx.beginPath()
      ctx.moveTo(x1, padTop)
      ctx.lineTo(x1, padTop + plotH)
      ctx.stroke()

      const tag = faultShortCode(fault.type)
      ctx.font = '700 8.5px "JetBrains Mono", monospace'
      const tw = ctx.measureText(tag).width + 6
      const midX = (x1 + x2) / 2
      ctx.fillStyle = '#0b0d10'
      ctx.fillRect(midX - tw / 2, padTop + 2, tw, 12)
      ctx.strokeRect(midX - tw / 2, padTop + 2, tw, 12)
      ctx.fillStyle = isCrit ? '#ef4444' : '#f59e0b'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(tag, midX, padTop + 8)
    })

    // -110 dBm Coverage threshold reference line
    const holeY = Math.round(rsrpToY(-110)) + 0.5
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.5)'
    ctx.setLineDash([4, 3])
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(padLeft, holeY)
    ctx.lineTo(padLeft + plotW, holeY)
    ctx.stroke()
    ctx.setLineDash([])

    // Adaptive chart stride keeps scrubbing 20,000+ points locked at 60fps
    const chartStride = Math.max(1, Math.floor(samples.length / (plotW * 2)))

    // SINR trace (amber)
    if (samples.length > 1) {
      ctx.strokeStyle = '#f59e0b'
      ctx.lineWidth = 1.4
      ctx.beginPath()
      let down = false
      for (let i = 0; i < samples.length; i += chartStride) {
        const s = samples[i].sinrDb
        if (s === null) {
          down = false
          continue
        }
        const x = idxToX(i)
        const y = sinrToY(s)
        if (!down) {
          ctx.moveTo(x, y)
          down = true
        } else {
          ctx.lineTo(x, y)
        }
      }
      ctx.stroke()
    }

    // RSRP trace (cyan, turns red below -110 dBm) batched by contiguous color runs
    if (samples.length > 1) {
      ctx.lineWidth = 2
      let activeCol = samples[0].rsrpDbm < -110 ? '#ef4444' : '#22d3ee'
      ctx.strokeStyle = activeCol
      ctx.beginPath()
      ctx.moveTo(idxToX(0), rsrpToY(samples[0].rsrpDbm))

      for (let i = chartStride; i < samples.length; i += chartStride) {
        const curr = samples[i]
        const col = curr.rsrpDbm < -110 ? '#ef4444' : '#22d3ee'
        const x = idxToX(i)
        const y = rsrpToY(curr.rsrpDbm)
        if (col === activeCol) {
          ctx.lineTo(x, y)
        } else {
          ctx.lineTo(x, y)
          ctx.stroke()
          activeCol = col
          ctx.strokeStyle = activeCol
          ctx.beginPath()
          ctx.moveTo(x, y)
        }
      }
      const last = samples[samples.length - 1]
      ctx.lineTo(idxToX(samples.length - 1), rsrpToY(last.rsrpDbm))
      ctx.stroke()
    }

    // Synchronized scrub cursor line
    if (activeSample) {
      const cx = idxToX(safeIdx)
      ctx.strokeStyle = '#e6edf3'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(cx, padTop)
      ctx.lineTo(cx, padTop + plotH)
      ctx.stroke()

      ctx.fillStyle = activeSample.rsrpDbm < -110 ? '#ef4444' : '#22d3ee'
      ctx.beginPath()
      ctx.arc(cx, rsrpToY(activeSample.rsrpDbm), 3.5, 0, Math.PI * 2)
      ctx.fill()

      if (activeSample.sinrDb !== null) {
        ctx.fillStyle = '#f59e0b'
        ctx.beginPath()
        ctx.arc(cx, sinrToY(activeSample.sinrDb), 3, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    ctx.restore()
    ctx.restore()
  }, [
    chartSize,
    samples,
    filteredFaults,
    selectedFaultId,
    activeSample,
    safeIdx,
    plotW,
    plotH,
  ])

  const scrubFromPointer = (clientX: number) => {
    const canvas = chartCanvasRef.current
    if (!canvas || samples.length === 0) return
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const norm = Math.max(0, Math.min(1, (x - padLeft) / Math.max(plotW, 1)))
    const idx = Math.round(norm * (samples.length - 1))
    setIsPlaying(false)
    setSelectedIdx(idx)
  }

  const handleChartPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    isScrubbingRef.current = true
    scrubFromPointer(e.clientX)
  }

  const handleChartPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!isScrubbingRef.current) return
    scrubFromPointer(e.clientX)
  }

  const handleChartPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    isScrubbingRef.current = false
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const ingestFile = async (file: File) => {
    const seq = ++uploadSeqRef.current
    setIsParsingLog(true)
    setParsingFileName(file.name)
    setUploadError(null)

    try {
      const text = await file.text()
      if (seq !== uploadSeqRef.current) return

      const client = workerClientRef.current ?? createRfLogWorkerClient()
      workerClientRef.current = client

      const outcome = await client.analyze(text, file.name)
      if (outcome.status === 'stale' || seq !== uploadSeqRef.current) return

      if (outcome.log.samples.length === 0) {
        setUploadError(
          outcome.log.warnings[0] ??
            'Could not parse any valid GPS + RSRP samples.',
        )
        return
      }

      setUploadError(null)
      setUploadedResult({
        log: outcome.log,
        analysis: outcome.analysis,
        durationMs: outcome.durationMs,
        mode: outcome.mode,
      })
      setSelectedIdx(0)
      setSelectedFaultId(null)
      setSimulatedFaultIds({})
      setFaultFilter('all')
      setIsPlaying(false)
    } catch {
      if (seq === uploadSeqRef.current) {
        setUploadError('Failed to read or analyze the selected log file.')
      }
    } finally {
      if (seq === uploadSeqRef.current) {
        setIsParsingLog(false)
        setParsingFileName(null)
      }
    }
  }

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void ingestFile(file)
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void ingestFile(file)
  }

  const handleSelectFault = (fault: RfFaultEvent) => {
    setIsPlaying(false)
    setSelectedFaultId((prev) => (prev === fault.id ? null : fault.id))
    setSelectedIdx(fault.startIdx)
    const map = mapRef.current
    if (map) {
      map.setView([fault.lat, fault.lon], Math.max(map.getZoom(), 16), {
        animate: true,
      })
    }
  }

  const handleToggleSimulateFix = (faultId: string) => {
    setSimulatedFaultIds((prev) => ({
      ...prev,
      [faultId]: !prev[faultId],
    }))
  }

  const handleDownloadSampleTsv = () => {
    const sample = getSampleFieldTraceById(selectedSampleId)
    const tsv = exportFieldLogToGNetTrackTsv(sample.log)
    triggerTextDownload(
      tsv,
      `gnettrack-sample-${sample.id}.txt`,
      'text/tab-separated-values;charset=utf-8;',
    )
  }

  const handleExportReport = (format: 'md' | 'json') => {
    const logMeta = {
      fileName: activeLog.name,
      sampleCount: activeLog.samples.length,
      sourceFormat: activeLog.sourceFormat,
      parseMode: uploadedResult ? uploadedResult.mode : ('preset' as const),
      parseDurationMs: uploadedResult ? uploadedResult.durationMs : null,
    }
    const summary = buildReportSummaryFromLog(activeLog, kpis)
    const content =
      format === 'md'
        ? buildDiagnosticMarkdownReport(logMeta, summary, faults)
        : buildDiagnosticJsonReport(logMeta, summary, faults)
    const mimeType =
      format === 'md'
        ? 'text/markdown;charset=utf-8;'
        : 'application/json;charset=utf-8;'
    triggerTextDownload(content, buildReportFilename(format), mimeType)
  }

  const handleTogglePlay = () => {
    if (!isPlaying && safeIdx >= samples.length - 1) {
      setSelectedIdx(0)
      setIsPlaying(true)
      return
    }
    setIsPlaying((p) => !p)
  }

  const clearUploadedLog = () => {
    uploadSeqRef.current += 1
    workerClientRef.current?.cancelPending()
    setIsParsingLog(false)
    setParsingFileName(null)
    setUploadedResult(null)
    setUploadError(null)
    setSelectedIdx(0)
    setSelectedFaultId(null)
    setSimulatedFaultIds({})
    setFaultFilter('all')
    setIsPlaying(false)
  }

  return (
    <div className="field-analyzer-shell">
      {/* Middle Workspace: Left Diagnostics & Import Rail + Main Leaflet Street Map */}
      <main className="field-workspace-middle">
        <aside
          className="field-rail"
          aria-label="Field Drive-Test Diagnostics and Import"
        >
          {/* Dataset Switcher + Drag-and-Drop G-NetTrack / CSV Upload */}
          <div className="rail-section">
            <div className="rail-header">
              <h2 className="rail-title">Drive-Test Dataset</h2>
              <span className="field-format-badge mono">
                {uploadedLog
                  ? uploadedLog.sourceFormat === 'gnettrack'
                    ? 'G-NETTRACK'
                    : 'RF CSV'
                  : 'BUILT-IN SAMPLE'}
              </span>
            </div>

            <select
              id="field-trace-select"
              className="instrument-select field-select-full"
              value={uploadedLog ? '__uploaded__' : selectedSampleId}
              onChange={(e) => {
                if (e.target.value === '__uploaded__') return
                setSelectedSampleId(e.target.value)
                clearUploadedLog()
              }}
            >
              {uploadedLog && (
                <option value="__uploaded__">
                  Uploaded: {uploadedLog.name} ({uploadedLog.samples.length} pts)
                </option>
              )}
              {SAMPLE_FIELD_TRACES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>

            <div
              id="field-dropzone"
              className={`field-dropzone ${isDragOver ? 'field-dropzone--active' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setIsDragOver(true)
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
            >
              <span className="field-dropzone__title">
                Drop G-NetTrack TSV/CSV or RF CSV
              </span>
              <span className="field-dropzone__sub">
                or click to load your own drive-test log (100% local · Web Worker)
              </span>
            </div>

            <input
              ref={fileInputRef}
              id="field-file-input"
              type="file"
              accept=".txt,.tsv,.csv,text/plain,text/csv,text/tab-separated-values"
              className="hidden-file-input"
              onChange={handleFileChange}
            />

            <div className="field-dataset-actions">
              <button
                type="button"
                id="btn-download-sample-tsv"
                className="hw-btn hw-btn--sm"
                onClick={handleDownloadSampleTsv}
              >
                Download Sample G-NetTrack TSV
              </button>
              {uploadedLog && (
                <button
                  type="button"
                  className="hw-btn hw-btn--sm hw-btn--warn"
                  onClick={clearUploadedLog}
                >
                  Back to Samples
                </button>
              )}
            </div>

            {isParsingLog && (
              <div
                id="field-worker-busy"
                className="field-worker-status mono"
                role="status"
                aria-live="polite"
              >
                <span className="field-worker-dot" aria-hidden="true" />
                <span>
                  Analyzing log in Web Worker...
                  {parsingFileName ? ` (${parsingFileName})` : ''}
                </span>
              </div>
            )}

            {uploadedResult && !isParsingLog && (
              <div
                id="field-worker-summary"
                className="field-worker-summary mono"
              >
                Parsed {uploadedResult.log.samples.length.toLocaleString()}{' '}
                samples in {formatParseDurationMs(uploadedResult.durationMs)} (
                {uploadedResult.mode === 'worker' ? 'Worker' : 'Sync'})
              </div>
            )}

            {uploadError && (
              <div className="field-warning field-warning--err mono">
                {uploadError}
              </div>
            )}
            {activeLog.warnings.length > 0 && (
              <div className="field-warning mono">
                {activeLog.warnings[0]}
              </div>
            )}
          </div>

          {/* Field KPI Summary Cards */}
          <div className="rail-section">
            <div className="rail-header">
              <h2 className="rail-title">Field KPI Summary</h2>
              <span className="mono" style={{ fontSize: 10, color: '#8b95a5' }}>
                {kpis.totalDistanceKm.toFixed(2)} km · {kpis.sampleCount} pts
              </span>
            </div>

            <div className="field-kpi-grid">
              <div className="metric-cell">
                <div className="metric-label">Mean / P10 RSRP</div>
                <div className="metric-value metric-value--sm val-cyan">
                  {kpis.meanRsrpDbm.toFixed(1)}
                  <span className="metric-unit">/ {kpis.p10RsrpDbm.toFixed(1)}</span>
                </div>
              </div>

              <div className="metric-cell">
                <div className="metric-label">Mean / P10 SINR</div>
                <div className="metric-value metric-value--sm val-amber">
                  {kpis.meanSinrDb !== null
                    ? `${kpis.meanSinrDb >= 0 ? '+' : ''}${kpis.meanSinrDb.toFixed(1)}`
                    : '—'}
                  {kpis.p10SinrDb !== null && (
                    <span className="metric-unit">
                      / {kpis.p10SinrDb.toFixed(1)} dB
                    </span>
                  )}
                </div>
              </div>

              <div className="metric-cell">
                <div className="metric-label">Mean DL Tput</div>
                <div className="metric-value metric-value--sm val-green">
                  {kpis.meanDlMbps !== null
                    ? `${kpis.meanDlMbps.toFixed(1)}`
                    : '—'}
                  {kpis.meanDlMbps !== null && (
                    <span className="metric-unit">Mbps</span>
                  )}
                </div>
              </div>

              <div className="metric-cell">
                <div className="metric-label">HO / Ping-Pong</div>
                <div className="metric-value metric-value--sm">
                  {kpis.handoverCount}
                  <span className="metric-unit">
                    ({kpis.pingPongRatePct.toFixed(0)}% PP)
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Automated RF Fault Diagnostics List */}
          <div className="rail-section">
            <div className="rail-header">
              <h2 className="rail-title">Automated RF Faults</h2>
              <span
                className={`mono ${faults.length > 0 ? 'val-red' : 'val-green'}`}
                style={{ fontSize: 10, fontWeight: 600 }}
              >
                {faults.length} DETECTED
              </span>
            </div>

            <div
              className="fault-filter-bar"
              role="group"
              aria-label="Filter RF Faults"
            >
              {(
                [
                  { id: 'all', label: `All (${faults.length})` },
                  {
                    id: 'COVERAGE_HOLE',
                    label: `Hole (${kpis.faultCounts.coverageHole})`,
                  },
                  {
                    id: 'PILOT_POLLUTION',
                    label: `Pilot (${kpis.faultCounts.pilotPollution})`,
                  },
                  {
                    id: 'PING_PONG',
                    label: `PP (${kpis.faultCounts.pingPong})`,
                  },
                  {
                    id: 'TOO_LATE_HO',
                    label: `Late HO (${kpis.faultCounts.tooLateHo})`,
                  },
                ] as { id: FaultFilter; label: string }[]
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  id={`fault-filter-${item.id}`}
                  className={`fault-pill ${faultFilter === item.id ? 'fault-pill--active' : ''}`}
                  onClick={() => setFaultFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="fault-list">
              {filteredFaults.length === 0 ? (
                <div className="event-empty">
                  No faults in this category for current drive log.
                </div>
              ) : (
                filteredFaults.map((fault) => {
                  const isSelected = fault.id === selectedFaultId
                  const isSimulating = Boolean(simulatedFaultIds[fault.id])
                  const guidance = getFaultGuidance(fault)
                  const simFix = isSimulating
                    ? simulateFaultFix(fault, samples)
                    : null
                  return (
                    <div
                      key={fault.id}
                      className={`fault-card ${isSelected ? 'fault-card--selected' : ''}`}
                    >
                      <button
                        type="button"
                        className="fault-card__btn"
                        onClick={() => handleSelectFault(fault)}
                      >
                        <div className="fault-card__top">
                          <span
                            className={`fault-sev-tag fault-sev-tag--${fault.severity}`}
                          >
                            {fault.severity === 'critical' ? 'CRIT' : 'WARN'}
                          </span>
                          <span className="fault-card__name">{fault.label}</span>
                          <span className="fault-card__time mono">
                            {fault.startTime.toFixed(0)}s
                          </span>
                        </div>
                        <div className="fault-card__meta mono">
                          <span>PCI-{fault.servingPci}</span>
                          <span>·</span>
                          <span>
                            {fault.lat.toFixed(4)}, {fault.lon.toFixed(4)}
                          </span>
                        </div>
                        <p className="fault-card__impact">
                          {guidance.userImpact}
                        </p>
                      </button>

                      <div className="fault-card__actions">
                        <button
                          type="button"
                          className={`fault-sim-toggle ${isSimulating ? 'fault-sim-toggle--active' : ''}`}
                          aria-pressed={isSimulating}
                          onClick={() => handleToggleSimulateFix(fault.id)}
                        >
                          {isSimulating ? 'Hide Fix Preview' : 'Simulate Fix'}
                        </button>
                        <span className="fault-sim-hint mono">
                          {isSimulating
                            ? 'Before → After'
                            : 'Preview RF parameter fix'}
                        </span>
                      </div>

                      {simFix && (
                        <div
                          className="fault-sim-strip"
                          role="region"
                          aria-label={`Simulated fix preview for ${fault.label}`}
                        >
                          <div className="fault-sim-head">
                            <span className="fault-sim-pill mono">
                              SIMULATED
                            </span>
                            <span className="fault-sim-param mono">
                              {simFix.parameterChange}
                            </span>
                          </div>

                          <div className="fault-sim-rows mono">
                            {simFix.deltaSummary.map((row) => (
                              <div key={row.label} className="fault-sim-row">
                                <span className="fault-sim-row__label">
                                  {row.label}
                                </span>
                                <span className="fault-sim-row__vals">
                                  <span className="fault-sim-row__before">
                                    {row.before}
                                  </span>
                                  <span className="fault-sim-row__arrow">→</span>
                                  <span className="fault-sim-row__after">
                                    {row.after}
                                  </span>
                                </span>
                                <span className="fault-sim-row__delta">
                                  {row.delta}
                                </span>
                              </div>
                            ))}
                          </div>

                          <span className="fault-sim-note mono">
                            {simFix.projectionLabel} · raw measured log unchanged
                          </span>
                        </div>
                      )}

                      {isSelected && (
                        <div className="fault-card__detail">
                          <div className="fault-detail-row">
                            <span className="fault-detail-k">USER IMPACT</span>
                            <p className="fault-detail-v">
                              {guidance.userImpact}
                            </p>
                          </div>
                          <div className="fault-detail-row">
                            <span className="fault-detail-k val-cyan">
                              RECOMMENDED ACTION
                            </span>
                            <p className="fault-detail-v">
                              {guidance.recommendedAction}
                            </p>
                          </div>
                          <div className="fault-detail-row">
                            <span className="fault-detail-k">RF EVIDENCE</span>
                            <p className="fault-detail-v">{fault.rootCause}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* Per-PCI Breakdown Table */}
          <div className="rail-section">
            <div className="rail-header">
              <h2 className="rail-title">Per-PCI Breakdown</h2>
              <span className="mono" style={{ fontSize: 10, color: '#8b95a5' }}>
                {kpis.perPciBreakdown.length} CELLS
              </span>
            </div>

            <div className="pci-table mono">
              <div className="pci-table__head">
                <span>PCI</span>
                <span>TECH</span>
                <span>SHARE</span>
                <span>RSRP</span>
                <span>SINR</span>
              </div>
              {kpis.perPciBreakdown.map((row) => (
                <div key={row.pci} className="pci-table__row">
                  <span className="pci-cell-id">
                    <span
                      className="pci-swatch"
                      style={{
                        background: getPciColor(
                          row.pci,
                          activeLog.summary.uniquePcis,
                        ),
                      }}
                    />
                    {row.pci}
                  </span>
                  <span>{row.tech}</span>
                  <span>{row.servingSharePct.toFixed(1)}%</span>
                  <span className="val-cyan">{row.meanRsrpDbm.toFixed(1)}</span>
                  <span className="val-amber">
                    {row.meanSinrDb !== null ? row.meanSinrDb.toFixed(1) : '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </aside>

        {/* Main Daylight-Editorial Leaflet Street Map */}
        <section
          className="field-map-panel"
          aria-label="GPS Drive-Test Street Map"
        >
          <div className="canvas-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="field-label-inline">Metric</span>
              <div
                className="segmented-group"
                role="group"
                aria-label="Map Color Metric"
              >
                {(
                  [
                    { id: 'rsrp', label: 'RSRP' },
                    { id: 'sinr', label: 'SINR' },
                    { id: 'dl', label: 'DL Mbps' },
                    { id: 'pci', label: 'Serving PCI' },
                  ] as { id: MapMetric; label: string }[]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    id={`field-metric-${m.id}`}
                    className={`seg-btn ${mapMetric === m.id ? 'seg-btn--active' : ''}`}
                    onClick={() => setMapMetric(m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-map-actions">
              {isDisplayDownsampled && (
                <span
                  id="field-canvas-badge"
                  className="field-canvas-badge mono"
                  title={`All ${samples.length.toLocaleString()} raw samples analyzed by RF diagnostics; map markers rendered on Canvas at 1/${markerStride} stride`}
                >
                  {samples.length.toLocaleString()} pts (canvas)
                </span>
              )}
              <button
                type="button"
                id="btn-fit-route"
                className="hw-btn hw-btn--sm"
                onClick={() => fitMapToLog(activeLog)}
              >
                Fit Route
              </button>
              <div
                className="export-report-group"
                role="group"
                aria-label="Export Diagnostic Report"
              >
                <span className="export-report-label">Export Report</span>
                <button
                  type="button"
                  id="btn-export-report-md"
                  className="hw-btn hw-btn--sm hw-btn--active"
                  onClick={() => handleExportReport('md')}
                  title="Download Markdown diagnostic report (.md)"
                >
                  .md
                </button>
                <button
                  type="button"
                  id="btn-export-report-json"
                  className="hw-btn hw-btn--sm"
                  onClick={() => handleExportReport('json')}
                  title="Download JSON diagnostic report (.json)"
                >
                  .json
                </button>
              </div>
            </div>
          </div>

          <div className="field-map-stage">
            <div ref={mapContainerRef} className="leaflet-host" />

            {/* Compact floating RF metric legend */}
            <div className="field-map-legend mono">
              {mapMetric === 'rsrp' && (
                <>
                  <span className="legend-title">RSRP (dBm)</span>
                  <span className="map-leg-item">
                    <i style={{ background: '#0891b2' }} /> ≥-85
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#059669' }} /> -98
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#d97706' }} /> -110
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#dc2626' }} /> &lt;-110
                  </span>
                </>
              )}
              {mapMetric === 'sinr' && (
                <>
                  <span className="legend-title">SINR (dB)</span>
                  <span className="map-leg-item">
                    <i style={{ background: '#0891b2' }} /> ≥15
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#059669' }} /> ≥6
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#d97706' }} /> ≥0
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#dc2626' }} /> &lt;0
                  </span>
                </>
              )}
              {mapMetric === 'dl' && (
                <>
                  <span className="legend-title">DL Mbps</span>
                  <span className="map-leg-item">
                    <i style={{ background: '#0891b2' }} /> ≥220
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#059669' }} /> ≥90
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#d97706' }} /> ≥25
                  </span>
                  <span className="map-leg-item">
                    <i style={{ background: '#dc2626' }} /> &lt;25
                  </span>
                </>
              )}
              {mapMetric === 'pci' && (
                <>
                  <span className="legend-title">Serving PCI</span>
                  {activeLog.summary.uniquePcis.slice(0, 6).map((pci) => (
                    <span key={pci} className="map-leg-item">
                      <i
                        style={{
                          background: getPciColor(
                            pci,
                            activeLog.summary.uniquePcis,
                          ),
                        }}
                      />
                      {pci}
                    </span>
                  ))}
                </>
              )}
            </div>

            {activeFault && (
              <div className="field-fault-banner">
                <span
                  className={`fault-sev-tag fault-sev-tag--${activeFault.severity}`}
                >
                  {activeFault.label}
                </span>
                <span className="field-fault-banner__text">
                  {getFaultGuidance(activeFault).userImpact}
                </span>
                <button
                  type="button"
                  className="hw-btn hw-btn--sm"
                  onClick={() => setSelectedFaultId(null)}
                >
                  ×
                </button>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Bottom Synchronized Telemetry Strip */}
      <section
        className="field-telemetry-strip"
        aria-label="Synchronized Field Telemetry and Neighbor Cells"
      >
        <div className="scope-pane">
          <div className="pane-header">
            <div className="field-playback-controls">
              <button
                type="button"
                id="btn-field-play"
                className={`hw-btn hw-btn--sm ${isPlaying ? 'hw-btn--active' : ''}`}
                onClick={handleTogglePlay}
              >
                {isPlaying ? 'Pause' : 'Play'}
              </button>
              <div className="segmented-group" role="group" aria-label="Playback Speed">
                {[1, 2, 4].map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    className={`seg-btn seg-btn--xs ${playSpeed === spd ? 'seg-btn--active' : ''}`}
                    onClick={() => setPlaySpeed(spd)}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
              <input
                id="field-scrubber"
                type="range"
                className="hw-range field-scrubber"
                min={0}
                max={Math.max(samples.length - 1, 0)}
                step={1}
                value={safeIdx}
                aria-label="Sample Scrubber"
                onChange={(e) => {
                  setIsPlaying(false)
                  setSelectedIdx(Number(e.target.value))
                }}
              />
              <span className="mono field-scrub-clock">
                {activeSample ? `${activeSample.timeS.toFixed(0)}s` : '0s'} /{' '}
                {kpis.durationS.toFixed(0)}s
              </span>
            </div>

            <div className="scope-legend">
              <span className="scope-key">
                <span className="scope-swatch scope-swatch--cyan" />
                RSRP (dBm)
              </span>
              <span className="scope-key">
                <span className="scope-swatch scope-swatch--amber" />
                SINR (dB)
              </span>
            </div>
          </div>

          <div className="scope-canvas-wrap" ref={chartWrapRef}>
            <canvas
              ref={chartCanvasRef}
              className="scope-canvas"
              onPointerDown={handleChartPointerDown}
              onPointerMove={handleChartPointerMove}
              onPointerUp={handleChartPointerUp}
              onPointerCancel={handleChartPointerUp}
            />
          </div>
        </div>

        {/* Right Bottom Pane: Live Serving + Neighbor Cell Table */}
        <div className="event-pane">
          <div className="pane-header">
            <span className="pane-title">Serving &amp; Neighbor Cells</span>
            {activeSample && (
              <span className="mono" style={{ fontSize: 10, color: '#8b95a5' }}>
                {activeSample.speedKmh !== null
                  ? `${activeSample.speedKmh.toFixed(0)} km/h · `
                  : ''}
                {activeSample.lat.toFixed(4)}, {activeSample.lon.toFixed(4)}
              </span>
            )}
          </div>

          {activeSample ? (
            <div className="neighbor-pane-body mono">
              <div className="serving-summary-bar">
                <span className="val-cyan">
                  SRV PCI-{activeSample.pci} ({activeSample.networkTech})
                </span>
                <span>
                  {activeSample.rsrpDbm.toFixed(1)} dBm ·{' '}
                  {activeSample.sinrDb !== null
                    ? `${activeSample.sinrDb >= 0 ? '+' : ''}${activeSample.sinrDb.toFixed(1)} dB`
                    : 'SINR —'}{' '}
                  ·{' '}
                  {activeSample.dlMbps !== null
                    ? `${activeSample.dlMbps.toFixed(1)} Mbps`
                    : '—'}
                </span>
              </div>

              <div className="neighbor-table">
                <div className="neighbor-table__head">
                  <span>SLOT</span>
                  <span>PCI</span>
                  <span>RSRP</span>
                  <span>Δ VS SRV</span>
                </div>
                {activeSample.neighbors.length === 0 ? (
                  <div className="event-empty">
                    No neighbor measurements logged at t={activeSample.timeS.toFixed(0)}s
                  </div>
                ) : (
                  activeSample.neighbors.map((nb, idx) => {
                    const delta = nb.rsrpDbm - activeSample.rsrpDbm
                    const deltaCls =
                      delta >= 3
                        ? 'val-red'
                        : delta >= -5
                          ? 'val-amber'
                          : 'text-muted'
                    return (
                      <div key={`${idx}-${nb.pci ?? nb.cellId ?? idx}`} className="neighbor-table__row">
                        <span className="rrc-cell-ch">N{idx + 1}</span>
                        <span>
                          {nb.pci !== null
                            ? `PCI-${nb.pci}`
                            : (nb.cellId ?? '—')}
                        </span>
                        <span className="val-amber">
                          {nb.rsrpDbm.toFixed(1)} dBm
                        </span>
                        <span className={deltaCls}>
                          {delta >= 0 ? '+' : ''}
                          {delta.toFixed(1)} dB
                        </span>
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="event-empty">No drive-test samples loaded.</div>
          )}
        </div>
      </section>
    </div>
  )
}
