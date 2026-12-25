import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import type { DriveTestKpiReport } from '../lib/kpiEngine'
import type {
  TelemetryEvent,
  TelemetryEventType,
  TelemetrySample,
} from '../lib/rfEngine'
import {
  exportRrcTraceJson,
  triggerJsonDownload,
  type RrcFieldValue,
  type RrcMessage,
  type RrcSeverity,
} from '../lib/rrcSignaling'

export type BottomDockTab = 'oscilloscope' | 'kpi' | 'rrc'
type RrcFilter = 'all' | 'handover' | 'rlf'

interface TelemetryStripProps {
  samples: readonly TelemetrySample[]
  events: readonly TelemetryEvent[]
  rrcMessages: readonly RrcMessage[]
  scenarioId: string
  rlfThresholdDbm: number
  durationS: number
  currentTimeS: number
  isPlaying: boolean
  highlightedTimeS: number | null
  onHighlightTime: (timeS: number | null) => void
  currentKpi: DriveTestKpiReport
  baselineKpi: DriveTestKpiReport | null
  onPinBaseline: () => void
  onClearBaseline: () => void
}

const MIN_RSRP = -130
const MAX_RSRP = -55

function eventColor(type: TelemetryEventType): string {
  switch (type) {
    case 'HANDOVER':
      return '#22d3ee'
    case 'PING_PONG':
      return '#f59e0b'
    case 'RLF_CALL_DROP':
      return '#ef4444'
    case 'RECOVERY':
      return '#10b981'
  }
}

function eventShortTag(type: TelemetryEventType): string {
  switch (type) {
    case 'HANDOVER':
      return 'HO'
    case 'PING_PONG':
      return 'PING-PONG'
    case 'RLF_CALL_DROP':
      return 'RLF DROP'
    case 'RECOVERY':
      return 'RECOVERY'
  }
}

function rrcSeverityClass(severity: RrcSeverity): string {
  switch (severity) {
    case 'handover':
      return 'val-cyan'
    case 'pingpong':
      return 'val-amber'
    case 'rlf':
      return 'val-red'
    case 'normal':
      return 'val-green'
  }
}

function rrcDirCompact(direction: RrcMessage['direction']): {
  label: string
  cls: string
} {
  switch (direction) {
    case 'UE -> gNB':
      return { label: 'UL →', cls: 'rrc-dir--ul' }
    case 'gNB -> UE':
      return { label: 'DL ←', cls: 'rrc-dir--dl' }
    case 'UE-L1 -> RRC':
      return { label: 'L1 !', cls: 'rrc-dir--l1' }
  }
}

function ladderArrowSpec(msg: RrcMessage): {
  span: 'ue-src' | 'ue-tgt' | 'ue-internal'
  dir: 'right' | 'left' | 'self'
} {
  switch (msg.messageType) {
    case 'MeasurementReport':
      return { span: 'ue-src', dir: 'right' }
    case 'RRCReconfiguration':
      return { span: 'ue-src', dir: 'left' }
    case 'RRCReconfigurationComplete':
      return { span: 'ue-tgt', dir: 'right' }
    case 'RadioLinkFailure_Indication':
      return { span: 'ue-internal', dir: 'self' }
    case 'RRCReestablishmentRequest':
      return { span: 'ue-tgt', dir: 'right' }
    case 'RRCReestablishment':
      return { span: 'ue-tgt', dir: 'left' }
    case 'RRCReestablishmentComplete':
      return { span: 'ue-tgt', dir: 'right' }
  }
}

function renderAsn1ScalarClass(val: string | number | boolean | null): string {
  if (val === 'pingPongDetected') return 'val-amber'
  if (val === 't310-Expiry' || val === 'otherFailure') return 'val-red'
  if (val === 'nominal') return 'val-green'
  if (typeof val === 'number') return 'val-cyan'
  return 'asn1-str'
}

function renderAsn1Tree(
  fields: Record<string, RrcFieldValue>,
  depth = 0,
): ReactNode[] {
  const nodes: ReactNode[] = []
  const entries = Object.entries(fields)
  for (let i = 0; i < entries.length; i++) {
    const [key, val] = entries[i]
    const indentPx = depth * 12
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      nodes.push(
        <div
          key={`${depth}-${key}`}
          className="asn1-line"
          style={{ paddingLeft: indentPx }}
        >
          <span className="asn1-key">{key}</span>
          <span className="asn1-brace"> {'{'}</span>
        </div>,
      )
      nodes.push(...renderAsn1Tree(val, depth + 1))
      nodes.push(
        <div
          key={`${depth}-${key}-end`}
          className="asn1-line"
          style={{ paddingLeft: indentPx }}
        >
          <span className="asn1-brace">{'}'}</span>
        </div>,
      )
    } else {
      const displayVal =
        val === null
          ? 'null'
          : Array.isArray(val)
            ? JSON.stringify(val)
            : String(val)
      const scalarClass = Array.isArray(val)
        ? 'asn1-str'
        : renderAsn1ScalarClass(val)
      nodes.push(
        <div
          key={`${depth}-${key}`}
          className="asn1-line"
          style={{ paddingLeft: indentPx }}
        >
          <span className="asn1-key">{key}: </span>
          <span className={scalarClass}>{displayVal}</span>
        </div>,
      )
    }
  }
  return nodes
}

type DeltaDirection = 'higher-better' | 'lower-better' | 'neutral'

interface KpiRowDef {
  key: string
  label: string
  unit: string
  baseline: number
  current: number
  decimals: number
  direction: DeltaDirection
}

function formatDelta(
  diff: number,
  decimals: number,
  unit: string,
): { text: string; isZero: boolean } {
  const threshold = decimals === 0 ? 0.5 : 0.05
  if (Math.abs(diff) < threshold) {
    return { text: '0', isZero: true }
  }
  const sign = diff > 0 ? '+' : ''
  return {
    text: `${sign}${diff.toFixed(decimals)}${unit ? ` ${unit}` : ''}`,
    isZero: false,
  }
}

function deltaClass(
  diff: number,
  direction: DeltaDirection,
  isZero: boolean,
): string {
  if (isZero || direction === 'neutral') return 'kpi-delta--neutral'
  const improved = direction === 'higher-better' ? diff > 0 : diff < 0
  return improved ? 'kpi-delta--good' : 'kpi-delta--bad'
}

export function TelemetryStrip({
  samples,
  events,
  rrcMessages,
  scenarioId,
  rlfThresholdDbm,
  durationS,
  currentTimeS,
  isPlaying,
  highlightedTimeS,
  onHighlightTime,
  currentKpi,
  baselineKpi,
  onPinBaseline,
  onClearBaseline,
}: TelemetryStripProps) {
  const [activeTab, setActiveTab] = useState<BottomDockTab>('oscilloscope')
  const [rrcFilter, setRrcFilter] = useState<RrcFilter>('all')
  const [selectedRrcId, setSelectedRrcId] = useState<string | null>(null)

  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [size, setSize] = useState({ width: 760, height: 170 })

  const filteredRrcMessages = useMemo(() => {
    if (rrcFilter === 'all') return rrcMessages
    if (rrcFilter === 'handover') {
      return rrcMessages.filter((m) => m.procedureKind === 'handover')
    }
    return rrcMessages.filter(
      (m) => m.procedureKind === 'rlf' || m.procedureKind === 'reestablishment',
    )
  }, [rrcMessages, rrcFilter])

  const selectedRrcMessage = useMemo(() => {
    if (filteredRrcMessages.length === 0) return null
    if (selectedRrcId) {
      const found = filteredRrcMessages.find((m) => m.id === selectedRrcId)
      if (found) return found
    }
    return filteredRrcMessages[filteredRrcMessages.length - 1]
  }, [filteredRrcMessages, selectedRrcId])

  const procedureMessages = useMemo(() => {
    if (!selectedRrcMessage) return []
    return rrcMessages.filter(
      (m) => m.procedureId === selectedRrcMessage.procedureId,
    )
  }, [rrcMessages, selectedRrcMessage])

  const ladderEndpoints = useMemo(() => {
    if (procedureMessages.length === 0) {
      return { srcLabel: 'Source gNB', tgtLabel: 'Target gNB' }
    }
    const first = procedureMessages[0]
    const last = procedureMessages[procedureMessages.length - 1]
    const srcPci = first.servingPci
    const tgtPci = last.targetPci ?? first.targetPci ?? null
    return {
      srcLabel: srcPci !== null ? `Src PCI-${srcPci}` : 'Source gNB',
      tgtLabel: tgtPci !== null ? `Tgt PCI-${tgtPci}` : 'Target gNB',
    }
  }, [procedureMessages])

  useEffect(() => {
    if (activeTab !== 'oscilloscope') return
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        })
      }
    }
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [activeTab])

  const padLeft = 44
  const padRight = 14
  const padTop = 16
  const padBottom = 22
  const plotW = Math.max(size.width - padLeft - padRight, 60)
  const plotH = Math.max(size.height - padTop - padBottom, 40)

  const maxTimeS = Math.max(
    durationS,
    samples.length > 0 ? samples[samples.length - 1].timeS : 10,
    1,
  )

  useEffect(() => {
    if (activeTab !== 'oscilloscope') return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const targetW = Math.round(size.width * dpr)
    const targetH = Math.round(size.height * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }

    ctx.save()
    ctx.scale(dpr, dpr)

    // Scope chassis
    ctx.fillStyle = '#0b0d10'
    ctx.fillRect(0, 0, size.width, size.height)

    // Plot area background
    ctx.fillStyle = '#0d1015'
    ctx.fillRect(padLeft, padTop, plotW, plotH)

    const timeToX = (tS: number) => padLeft + (tS / maxTimeS) * plotW
    const rsrpToY = (dbm: number) => {
      const clamped = Math.max(MIN_RSRP, Math.min(MAX_RSRP, dbm))
      const norm = (clamped - MIN_RSRP) / (MAX_RSRP - MIN_RSRP)
      return padTop + (1 - norm) * plotH
    }

    // Horizontal dBm graticule lines
    const dbmTicks = [-60, -80, -100, -120]
    ctx.font = '10px "JetBrains Mono", monospace'
    ctx.textBaseline = 'middle'

    dbmTicks.forEach((dbm) => {
      const y = Math.round(rsrpToY(dbm)) + 0.5
      ctx.strokeStyle = 'rgba(139, 149, 165, 0.14)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(padLeft, y)
      ctx.lineTo(padLeft + plotW, y)
      ctx.stroke()

      ctx.fillStyle = '#6f7b8c'
      ctx.textAlign = 'right'
      ctx.fillText(`${dbm}`, padLeft - 6, y)
    })

    // Vertical time graticule lines
    const timeStep = maxTimeS <= 10 ? 2 : maxTimeS <= 20 ? 2 : 5
    for (let t = 0; t <= maxTimeS + 0.001; t += timeStep) {
      const x = Math.round(timeToX(t)) + 0.5
      ctx.strokeStyle = 'rgba(139, 149, 165, 0.11)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(x, padTop)
      ctx.lineTo(x, padTop + plotH)
      ctx.stroke()

      ctx.fillStyle = '#6f7b8c'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      ctx.fillText(`${t.toFixed(0)}s`, x, padTop + plotH + 5)
    }

    // Plot border
    ctx.strokeStyle = '#222831'
    ctx.lineWidth = 1
    ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW, plotH)

    // RLF Threshold dashed red line
    const rlfY = Math.round(rsrpToY(rlfThresholdDbm)) + 0.5
    ctx.save()
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 3])
    ctx.beginPath()
    ctx.moveTo(padLeft, rlfY)
    ctx.lineTo(padLeft + plotW, rlfY)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.fillStyle = 'rgba(239, 68, 68, 0.9)'
    ctx.font = '600 9px "JetBrains Mono", monospace'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'bottom'
    ctx.fillText(`RLF ${rlfThresholdDbm} dBm`, padLeft + plotW - 4, rlfY - 2)
    ctx.restore()

    // Clip traces strictly to plot box
    ctx.save()
    ctx.beginPath()
    ctx.rect(padLeft, padTop, plotW, plotH)
    ctx.clip()

    // Event vertical marker lines
    events.forEach((evt) => {
      const ex = timeToX(evt.timeMs / 1000)
      const col = eventColor(evt.type)
      ctx.save()
      ctx.strokeStyle = col
      ctx.globalAlpha = 0.65
      ctx.lineWidth = 1
      ctx.setLineDash([2, 2])
      ctx.beginPath()
      ctx.moveTo(ex, padTop)
      ctx.lineTo(ex, padTop + plotH)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1

      // Small top flag marker
      const flag =
        evt.type === 'HANDOVER'
          ? 'HO'
          : evt.type === 'PING_PONG'
            ? 'PP'
            : evt.type === 'RLF_CALL_DROP'
              ? 'RLF'
              : 'REC'
      ctx.font = '700 8.5px "JetBrains Mono", monospace'
      const fw = ctx.measureText(flag).width + 6
      ctx.fillStyle = '#0b0d10'
      ctx.fillRect(ex - fw / 2, padTop + 2, fw, 12)
      ctx.strokeStyle = col
      ctx.strokeRect(ex - fw / 2, padTop + 2, fw, 12)
      ctx.fillStyle = col
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(flag, ex, padTop + 8)
      ctx.restore()
    })

    // Best Neighbor RSRP trace (Amber)
    if (samples.length > 1) {
      ctx.strokeStyle = '#f59e0b'
      ctx.lineWidth = 1.4
      ctx.beginPath()
      let penDown = false
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]
        if (s.neighborRsrpDbm === null) {
          penDown = false
          continue
        }
        const x = timeToX(s.timeS)
        const y = rsrpToY(s.neighborRsrpDbm)
        if (!penDown) {
          ctx.moveTo(x, y)
          penDown = true
        } else {
          ctx.lineTo(x, y)
        }
      }
      ctx.stroke()
    }

    // Serving RSRP trace (Cyan when connected, Red during RLF_DROP)
    if (samples.length > 1) {
      ctx.lineWidth = 2
      for (let i = 1; i < samples.length; i++) {
        const prev = samples[i - 1]
        const curr = samples[i]
        ctx.strokeStyle =
          curr.linkState === 'RLF_DROP' ? '#ef4444' : '#22d3ee'
        ctx.beginPath()
        ctx.moveTo(timeToX(prev.timeS), rsrpToY(prev.servingRsrpDbm))
        ctx.lineTo(timeToX(curr.timeS), rsrpToY(curr.servingRsrpDbm))
        ctx.stroke()
      }
    }

    // Current playback cursor line
    if (currentTimeS > 0 && currentTimeS <= maxTimeS) {
      const cx = timeToX(currentTimeS)
      ctx.strokeStyle = 'rgba(230, 237, 243, 0.32)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(cx, padTop)
      ctx.lineTo(cx, padTop + plotH)
      ctx.stroke()
    }

    // Highlighted Event / Inspection Cursor
    if (highlightedTimeS !== null) {
      const hx = timeToX(highlightedTimeS)
      ctx.strokeStyle = '#e6edf3'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(hx, padTop)
      ctx.lineTo(hx, padTop + plotH)
      ctx.stroke()

      // Find nearest sample to highlighted timestamp
      let nearest: TelemetrySample | null = null
      let bestDist = Infinity
      for (let i = 0; i < samples.length; i++) {
        const d = Math.abs(samples[i].timeS - highlightedTimeS)
        if (d < bestDist) {
          bestDist = d
          nearest = samples[i]
        }
      }

      if (nearest) {
        const sy = rsrpToY(nearest.servingRsrpDbm)
        ctx.fillStyle =
          nearest.linkState === 'RLF_DROP' ? '#ef4444' : '#22d3ee'
        ctx.beginPath()
        ctx.arc(hx, sy, 3.5, 0, Math.PI * 2)
        ctx.fill()

        const tipText = `t=${nearest.timeS.toFixed(2)}s  SRV ${nearest.servingRsrpDbm.toFixed(1)} dBm${
          nearest.neighborRsrpDbm !== null
            ? `  NBR ${nearest.neighborRsrpDbm.toFixed(1)} dBm`
            : ''
        }  DL ${nearest.throughputMbps.toFixed(1)} Mbps`

        ctx.font = '500 10px "JetBrains Mono", monospace'
        const tw = ctx.measureText(tipText).width + 12
        const tx = Math.max(
          padLeft + 4,
          Math.min(padLeft + plotW - tw - 4, hx - tw / 2),
        )
        const ty = padTop + plotH - 22

        ctx.fillStyle = 'rgba(11, 13, 16, 0.94)'
        ctx.fillRect(tx, ty, tw, 18)
        ctx.strokeStyle = '#e6edf3'
        ctx.lineWidth = 1
        ctx.strokeRect(tx, ty, tw, 18)
        ctx.fillStyle = '#e6edf3'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(tipText, tx + 6, ty + 9)
      }
    }

    ctx.restore()
    ctx.restore()
  }, [
    activeTab,
    size,
    samples,
    events,
    rlfThresholdDbm,
    maxTimeS,
    currentTimeS,
    highlightedTimeS,
    plotW,
    plotH,
  ])

  const handleScopeClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    if (x < padLeft || x > padLeft + plotW) {
      onHighlightTime(null)
      return
    }
    const t = ((x - padLeft) / plotW) * maxTimeS
    onHighlightTime(t)
  }

  const handleExportRrcJson = () => {
    const json = exportRrcTraceJson(rrcMessages)
    const filename = `cellscope-rrc-${scenarioId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
    triggerJsonDownload(json, filename)
  }

  const hoCount = events.filter((e) => e.type === 'HANDOVER').length
  const ppCount = events.filter((e) => e.type === 'PING_PONG').length
  const rlfCount = events.filter((e) => e.type === 'RLF_CALL_DROP').length

  const kpiRows: KpiRowDef[] = baselineKpi
    ? [
        {
          key: 'connected',
          label: 'Connected',
          unit: '%',
          baseline: baselineKpi.connectedPct,
          current: currentKpi.connectedPct,
          decimals: 1,
          direction: 'higher-better',
        },
        {
          key: 'rsrp',
          label: 'Mean RSRP',
          unit: 'dBm',
          baseline: baselineKpi.meanRsrpDbm,
          current: currentKpi.meanRsrpDbm,
          decimals: 1,
          direction: 'higher-better',
        },
        {
          key: 'sinr',
          label: 'Mean SINR',
          unit: 'dB',
          baseline: baselineKpi.meanSinrDb,
          current: currentKpi.meanSinrDb,
          decimals: 1,
          direction: 'higher-better',
        },
        {
          key: 'tput',
          label: 'Mean DL Tput',
          unit: 'Mbps',
          baseline: baselineKpi.meanThroughputMbps,
          current: currentKpi.meanThroughputMbps,
          decimals: 1,
          direction: 'higher-better',
        },
        {
          key: 'ho',
          label: 'Handovers',
          unit: '',
          baseline: baselineKpi.handoverCount,
          current: currentKpi.handoverCount,
          decimals: 0,
          direction: 'neutral',
        },
        {
          key: 'pp',
          label: 'Ping-Pong',
          unit: '',
          baseline: baselineKpi.pingPongCount,
          current: currentKpi.pingPongCount,
          decimals: 0,
          direction: 'lower-better',
        },
        {
          key: 'ppRate',
          label: 'Ping-Pong %',
          unit: '%',
          baseline: baselineKpi.pingPongRatePct,
          current: currentKpi.pingPongRatePct,
          decimals: 1,
          direction: 'lower-better',
        },
        {
          key: 'rlf',
          label: 'RLF Drops',
          unit: '',
          baseline: baselineKpi.rlfCount,
          current: currentKpi.rlfCount,
          decimals: 0,
          direction: 'lower-better',
        },
      ]
    : []

  return (
    <section
      className="telemetry-strip"
      aria-label="Telemetry Oscilloscope, KPIs, L3 RRC Trace, and Event Log"
    >
      <div className="scope-pane">
        <div className="pane-header">
          <div className="dock-tabs" role="tablist" aria-label="Bottom View">
            <button
              type="button"
              id="tab-oscilloscope"
              role="tab"
              aria-selected={activeTab === 'oscilloscope'}
              className={`dock-tab ${activeTab === 'oscilloscope' ? 'dock-tab--active' : ''}`}
              onClick={() => setActiveTab('oscilloscope')}
            >
              Oscilloscope
            </button>
            <button
              type="button"
              id="tab-kpi"
              role="tab"
              aria-selected={activeTab === 'kpi'}
              className={`dock-tab ${activeTab === 'kpi' ? 'dock-tab--active' : ''}`}
              onClick={() => setActiveTab('kpi')}
            >
              KPI &amp; A/B Compare
              {baselineKpi && <span className="dock-tab__pin">BASE</span>}
            </button>
            <button
              type="button"
              id="tab-rrc"
              role="tab"
              aria-selected={activeTab === 'rrc'}
              className={`dock-tab ${activeTab === 'rrc' ? 'dock-tab--active' : ''}`}
              onClick={() => setActiveTab('rrc')}
            >
              L3 RRC Trace
              <span className="dock-tab__count mono">{rrcMessages.length}</span>
            </button>
          </div>

          {activeTab === 'oscilloscope' && (
            <div className="scope-legend">
              <span className="scope-key">
                <span className="scope-swatch scope-swatch--cyan" />
                Serving RSRP
              </span>
              <span className="scope-key">
                <span className="scope-swatch scope-swatch--amber" />
                Best Neighbor
              </span>
              <span className="scope-key">
                <span className="scope-swatch scope-swatch--red-dash" />
                RLF Limit
              </span>
              {highlightedTimeS !== null && (
                <button
                  type="button"
                  className="hw-btn hw-btn--sm"
                  onClick={() => onHighlightTime(null)}
                >
                  Clear Cursor
                </button>
              )}
            </div>
          )}

          {activeTab === 'kpi' && (
            <div className="kpi-header-actions">
              {baselineKpi && (
                <span className="kpi-base-tag mono">
                  BASE Off {baselineKpi.configSnapshot.a3OffsetDb.toFixed(1)} ·
                  Hys {baselineKpi.configSnapshot.hysteresisDb.toFixed(1)} · TTT{' '}
                  {baselineKpi.configSnapshot.tttMs}ms
                </span>
              )}
              <button
                type="button"
                id="btn-pin-baseline"
                className={`hw-btn hw-btn--sm ${baselineKpi ? '' : 'hw-btn--active'}`}
                onClick={onPinBaseline}
              >
                {baselineKpi ? 'Re-Pin Baseline' : 'Pin Baseline'}
              </button>
              {baselineKpi && (
                <button
                  type="button"
                  id="btn-clear-baseline"
                  className="hw-btn hw-btn--sm hw-btn--warn"
                  onClick={onClearBaseline}
                >
                  Clear Baseline
                </button>
              )}
            </div>
          )}

          {activeTab === 'rrc' && (
            <div className="rrc-header-actions">
              <div
                className="segmented-group"
                role="group"
                aria-label="Filter RRC Messages"
              >
                {(['all', 'handover', 'rlf'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    id={`rrc-filter-${f}`}
                    className={`seg-btn seg-btn--xs ${rrcFilter === f ? 'seg-btn--active' : ''}`}
                    onClick={() => setRrcFilter(f)}
                  >
                    {f === 'all' ? 'All' : f === 'handover' ? 'Handover' : 'RLF'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                id="btn-export-rrc-json"
                className="hw-btn hw-btn--sm"
                onClick={handleExportRrcJson}
                disabled={rrcMessages.length === 0}
              >
                Export JSON
              </button>
            </div>
          )}
        </div>

        {activeTab === 'oscilloscope' && (
          <div className="scope-canvas-wrap" ref={wrapRef}>
            <canvas
              ref={canvasRef}
              className="scope-canvas"
              onClick={handleScopeClick}
            />
          </div>
        )}

        {activeTab === 'kpi' && (
          <div className="kpi-pane-body" aria-label="Full-Route Drive-Test KPIs">
            {!baselineKpi ? (
              <div className="kpi-summary-wrap">
                <div className="kpi-cards-grid">
                  <div className="kpi-card">
                    <span className="kpi-card__label">Connected</span>
                    <span
                      className={`kpi-card__val ${currentKpi.connectedPct < 98 ? 'val-amber' : 'val-green'}`}
                    >
                      {currentKpi.connectedPct.toFixed(1)}
                      <span className="metric-unit">%</span>
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-card__label">Mean RSRP</span>
                    <span className="kpi-card__val val-cyan">
                      {currentKpi.meanRsrpDbm.toFixed(1)}
                      <span className="metric-unit">dBm</span>
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-card__label">Mean SINR</span>
                    <span className="kpi-card__val">
                      {currentKpi.meanSinrDb >= 0 ? '+' : ''}
                      {currentKpi.meanSinrDb.toFixed(1)}
                      <span className="metric-unit">dB</span>
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-card__label">Mean DL Tput</span>
                    <span className="kpi-card__val val-cyan">
                      {currentKpi.meanThroughputMbps.toFixed(1)}
                      <span className="metric-unit">Mbps</span>
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-card__label">Handovers</span>
                    <span className="kpi-card__val">
                      {currentKpi.handoverCount}
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-card__label">Ping-Pong</span>
                    <span
                      className={`kpi-card__val ${currentKpi.pingPongCount > 0 ? 'val-amber' : 'val-green'}`}
                    >
                      {currentKpi.pingPongCount}
                      <span className="metric-unit">
                        ({currentKpi.pingPongRatePct.toFixed(0)}%)
                      </span>
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-card__label">RLF Drops</span>
                    <span
                      className={`kpi-card__val ${currentKpi.rlfCount > 0 ? 'val-red' : 'val-green'}`}
                    >
                      {currentKpi.rlfCount}
                      <span className="metric-unit">
                        ({currentKpi.totalDropDurationS.toFixed(1)}s)
                      </span>
                    </span>
                  </div>
                </div>
                <div className="kpi-hint-bar">
                  Full-route deterministic KPIs · Click{' '}
                  <strong>Pin Baseline</strong>, then tune A3 Offset,
                  Hysteresis, TTT, Band, or Azimuth to compare A/B deltas live.
                </div>
              </div>
            ) : (
              <div className="kpi-ab-wrap">
                <div className="kpi-ab-grid">
                  {kpiRows.map((row) => {
                    const diff = row.current - row.baseline
                    const formatted = formatDelta(diff, row.decimals, row.unit)
                    const cls = deltaClass(
                      diff,
                      row.direction,
                      formatted.isZero,
                    )
                    return (
                      <div key={row.key} className="kpi-ab-cell">
                        <div className="kpi-ab-cell__head">
                          <span className="kpi-card__label">{row.label}</span>
                          <span className={`kpi-delta mono ${cls}`}>
                            {formatted.text}
                          </span>
                        </div>
                        <div className="kpi-ab-cell__vals mono">
                          <span className="kpi-ab-base">
                            {row.baseline.toFixed(row.decimals)}
                          </span>
                          <span className="kpi-ab-arrow">→</span>
                          <span className="kpi-ab-curr">
                            {row.current.toFixed(row.decimals)}
                            {row.unit ? (
                              <span className="metric-unit">{row.unit}</span>
                            ) : null}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'rrc' && (
          <div
            className="rrc-inspector-grid"
            aria-label="3GPP TS 38.331 L3 RRC Signaling Inspector"
          >
            {/* Left Pane: QXDM-style L3 Message Table */}
            <div className="rrc-table-pane">
              <div className="rrc-table-head mono">
                <span>TIME</span>
                <span>DIR</span>
                <span>CH</span>
                <span>MESSAGE</span>
                <span>PCI</span>
              </div>
              <div className="rrc-table-body">
                {filteredRrcMessages.length === 0 ? (
                  <div className="event-empty">
                    {isPlaying
                      ? 'Monitoring RRC signaling — awaiting handover or RLF procedures...'
                      : 'Press Play to capture 3GPP TS 38.331 L3 RRC trace'}
                  </div>
                ) : (
                  filteredRrcMessages.map((msg) => {
                    const isSelected = selectedRrcMessage?.id === msg.id
                    const dirInfo = rrcDirCompact(msg.direction)
                    const pciLabel =
                      msg.targetPci !== undefined &&
                      msg.targetPci !== null &&
                      msg.servingPci !== null &&
                      msg.servingPci !== msg.targetPci
                        ? `${msg.servingPci}→${msg.targetPci}`
                        : msg.servingPci !== null
                          ? `${msg.servingPci}`
                          : '—'
                    return (
                      <button
                        key={msg.id}
                        type="button"
                        className={`rrc-row mono ${isSelected ? 'rrc-row--selected' : ''}`}
                        onClick={() => {
                          setSelectedRrcId(msg.id)
                          onHighlightTime(msg.timeS)
                        }}
                        title={msg.summary}
                      >
                        <span className="rrc-cell-time">
                          {msg.timeS.toFixed(2)}s
                        </span>
                        <span className={`rrc-dir ${dirInfo.cls}`}>
                          {dirInfo.label}
                        </span>
                        <span className="rrc-cell-ch">
                          {msg.channel === 'INTERNAL' ? 'INT' : msg.channel}
                        </span>
                        <span
                          className={`rrc-cell-msg ${rrcSeverityClass(msg.severity)}`}
                        >
                          {msg.messageType}
                        </span>
                        <span className="rrc-cell-pci">{pciLabel}</span>
                      </button>
                    )
                  })
                )}
              </div>
            </div>

            {/* Right Pane: Sequence Ladder + ASN.1 IE Decoder */}
            <div className="rrc-detail-pane">
              {selectedRrcMessage ? (
                <>
                  <div className="rrc-ladder" aria-label="RRC Sequence Ladder">
                    <div className="rrc-ladder-cols mono">
                      <span>UE</span>
                      <span>{ladderEndpoints.srcLabel}</span>
                      <span>{ladderEndpoints.tgtLabel}</span>
                    </div>
                    <div className="rrc-ladder-steps">
                      {procedureMessages.map((stepMsg) => {
                        const arrow = ladderArrowSpec(stepMsg)
                        const isActive = stepMsg.id === selectedRrcMessage.id
                        const sevCls = rrcSeverityClass(stepMsg.severity)
                        return (
                          <button
                            key={stepMsg.id}
                            type="button"
                            className={`rrc-ladder-row mono ${isActive ? 'rrc-ladder-row--active' : ''}`}
                            onClick={() => {
                              setSelectedRrcId(stepMsg.id)
                              onHighlightTime(stepMsg.timeS)
                            }}
                          >
                            {arrow.span === 'ue-internal' ? (
                              <span
                                className={`rrc-ladder-arrow rrc-ladder-arrow--internal ${sevCls}`}
                              >
                                [L1 ✕ T310] {stepMsg.messageType}
                              </span>
                            ) : (
                              <span
                                className={`rrc-ladder-arrow rrc-ladder-arrow--${arrow.span} ${sevCls}`}
                              >
                                {arrow.dir === 'left' ? '◄── ' : '── '}
                                {stepMsg.messageType}
                                {arrow.dir === 'right' ? ' ──►' : ' ──'}
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div
                    className="rrc-asn1-tree mono"
                    aria-label="Decoded ASN.1 Information Elements"
                  >
                    <div className="asn1-header">
                      <span className={rrcSeverityClass(selectedRrcMessage.severity)}>
                        {selectedRrcMessage.messageType}
                      </span>
                      <span className="asn1-meta">
                        {selectedRrcMessage.channel} · {selectedRrcMessage.direction} · t=
                        {selectedRrcMessage.timeS.toFixed(2)}s
                      </span>
                    </div>
                    <div className="asn1-body">
                      {renderAsn1Tree(selectedRrcMessage.decodedFields)}
                    </div>
                  </div>
                </>
              ) : (
                <div className="event-empty">
                  Select an L3 RRC message to inspect sequence ladder &amp; ASN.1
                  IEs
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="event-pane">
        <div className="pane-header">
          <span className="pane-title">3GPP Event Log</span>
          <div className="event-counters">
            <span className="val-cyan">HO:{hoCount}</span>
            <span className="val-amber">PP:{ppCount}</span>
            <span className="val-red">RLF:{rlfCount}</span>
          </div>
        </div>
        <div className="event-list" role="log" aria-live="polite">
          {events.length === 0 ? (
            <div className="event-empty">
              {isPlaying
                ? 'Monitoring drive-test — awaiting handover or RLF events...'
                : 'Press Play to start drive-test telemetry capture'}
            </div>
          ) : (
            events.map((evt) => {
              const evtSec = evt.timeMs / 1000
              const isSelected =
                highlightedTimeS !== null &&
                Math.abs(highlightedTimeS - evtSec) < 0.08
              return (
                <button
                  key={evt.id}
                  type="button"
                  className={`event-row ${isSelected ? 'event-row--selected' : ''}`}
                  onClick={() => {
                    if (activeTab === 'kpi') {
                      setActiveTab('oscilloscope')
                    }
                    onHighlightTime(isSelected ? null : evtSec)
                  }}
                  title={evt.message}
                >
                  <span className="event-time">{evtSec.toFixed(2)}s</span>
                  <span className={`event-tag event-tag--${evt.type}`}>
                    {eventShortTag(evt.type)}
                  </span>
                  <span className="event-msg">{evt.message}</span>
                </button>
              )
            })
          )}
        </div>
      </div>
    </section>
  )
}
