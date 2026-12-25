import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import type {
  TelemetryEvent,
  TelemetryEventType,
  TelemetrySample,
} from '../lib/rfEngine'

interface TelemetryStripProps {
  samples: readonly TelemetrySample[]
  events: readonly TelemetryEvent[]
  rlfThresholdDbm: number
  durationS: number
  currentTimeS: number
  isPlaying: boolean
  highlightedTimeS: number | null
  onHighlightTime: (timeS: number | null) => void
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

export function TelemetryStrip({
  samples,
  events,
  rlfThresholdDbm,
  durationS,
  currentTimeS,
  isPlaying,
  highlightedTimeS,
  onHighlightTime,
}: TelemetryStripProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [size, setSize] = useState({ width: 760, height: 170 })

  useEffect(() => {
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
  }, [])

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
        }  SINR ${nearest.sinrDb.toFixed(1)} dB`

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

  const hoCount = events.filter((e) => e.type === 'HANDOVER').length
  const ppCount = events.filter((e) => e.type === 'PING_PONG').length
  const rlfCount = events.filter((e) => e.type === 'RLF_CALL_DROP').length

  return (
    <section className="telemetry-strip" aria-label="Telemetry Oscilloscope and Event Log">
      <div className="scope-pane">
        <div className="pane-header">
          <span className="pane-title">RSRP Time-Series Oscilloscope</span>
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
        </div>
        <div className="scope-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="scope-canvas"
            onClick={handleScopeClick}
          />
        </div>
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
                  onClick={() =>
                    onHighlightTime(isSelected ? null : evtSec)
                  }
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
