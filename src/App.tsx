import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react'
import { ControlRail, type TowerUpdatePatch } from './components/ControlRail'
import { FieldAnalyzer } from './components/FieldAnalyzer'
import { RfCanvas, type HeatmapMode } from './components/RfCanvas'
import { TelemetryStrip } from './components/TelemetryStrip'
import {
  exportTelemetryCsv,
  parseTelemetryCsv,
  triggerCsvDownload,
} from './lib/csvTelemetry'
import {
  simulateDriveTestKpis,
  type DriveTestKpiReport,
} from './lib/kpiEngine'
import {
  createInitialHandoverState,
  estimateThroughputMbps,
  measureAllCells,
  sampleRoutePoint,
  stepHandoverMachine,
  type CellTower,
  type HandoverConfig,
  type HandoverState,
  type Obstacle,
  type Point2D,
  type TelemetryEvent,
  type TelemetrySample,
} from './lib/rfEngine'
import { generateRrcTraceFromEvents } from './lib/rrcSignaling'
import {
  SCENARIOS,
  cloneScenarioData,
  getScenarioById,
} from './lib/scenarios'

const SIM_STEP_MS = 50

interface CsvReplayState {
  filename: string
  samples: TelemetrySample[]
  events: TelemetryEvent[]
  durationS: number
}

function buildInitialSimulation(scenarioId: string) {
  const scenario = getScenarioById(scenarioId)
  const cloned = cloneScenarioData(scenario)
  const startPos = sampleRoutePoint(cloned.route, 0)
  const hoState = createInitialHandoverState(
    cloned.towers,
    startPos,
    cloned.obstacles,
    cloned.config,
  )
  const measurements = measureAllCells(
    cloned.towers,
    startPos,
    cloned.obstacles,
  )
  const serving =
    measurements.find((m) => m.towerId === hoState.servingTowerId) ??
    measurements[0] ??
    null
  const bestNeighbor =
    measurements.find((m) => m.towerId !== serving?.towerId) ?? null
  const sinrDb = serving?.sinrDb ?? -20

  const firstSample: TelemetrySample = {
    timeS: 0,
    ueX: startPos.x,
    ueY: startPos.y,
    servingPci: serving?.pci ?? null,
    servingBand: serving?.band ?? null,
    servingRsrpDbm: serving?.rsrpDbm ?? -140,
    neighborPci: bestNeighbor?.pci ?? null,
    neighborRsrpDbm: bestNeighbor?.rsrpDbm ?? null,
    sinrDb,
    throughputMbps: serving
      ? estimateThroughputMbps(sinrDb, serving.band, hoState.linkState)
      : 0,
    linkState: hoState.linkState,
    event: null,
  }

  return {
    scenario,
    towers: cloned.towers,
    obstacles: cloned.obstacles,
    route: cloned.route,
    config: cloned.config,
    uePosition: startPos,
    hoState,
    samples: [firstSample],
    events: [] as TelemetryEvent[],
  }
}

export type AppMode = 'field' | 'simulator'

export function App() {
  const [appMode, setAppMode] = useState<AppMode>('field')
  const initial = useMemo(() => buildInitialSimulation(SCENARIOS[0].id), [])

  const [scenarioId, setScenarioId] = useState<string>(initial.scenario.id)
  const [towers, setTowers] = useState<CellTower[]>(initial.towers)
  const [obstacles, setObstacles] = useState<Obstacle[]>(initial.obstacles)
  const [route, setRoute] = useState<Point2D[]>(initial.route)
  const [config, setConfig] = useState<HandoverConfig>(initial.config)
  const [selectedTowerId, setSelectedTowerId] = useState<string | null>(
    initial.towers[0]?.id ?? null,
  )

  const [uePosition, setUePosition] = useState<Point2D>(initial.uePosition)
  const [hoState, setHoState] = useState<HandoverState>(initial.hoState)
  const [samples, setSamples] = useState<TelemetrySample[]>(initial.samples)
  const [events, setEvents] = useState<TelemetryEvent[]>(initial.events)

  const [simTimeMs, setSimTimeMs] = useState<number>(0)
  const [isPlaying, setIsPlaying] = useState<boolean>(true)
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0)
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>('rsrp')
  const [highlightedTimeS, setHighlightedTimeS] = useState<number | null>(null)

  const [csvReplay, setCsvReplay] = useState<CsvReplayState | null>(null)
  const [csvNotice, setCsvNotice] = useState<string | null>(null)
  const [baselineKpi, setBaselineKpi] = useState<DriveTestKpiReport | null>(
    null,
  )

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Mutable simulation refs for glitch-free rAF stepping
  const simTimeRef = useRef(simTimeMs)
  const hoStateRef = useRef(hoState)
  const towersRef = useRef(towers)
  const obstaclesRef = useRef(obstacles)
  const routeRef = useRef(route)
  const configRef = useRef(config)
  const speedRef = useRef(playbackSpeed)
  const csvReplayRef = useRef(csvReplay)

  useEffect(() => {
    towersRef.current = towers
    obstaclesRef.current = obstacles
    routeRef.current = route
    configRef.current = config
    speedRef.current = playbackSpeed
    csvReplayRef.current = csvReplay
  }, [towers, obstacles, route, config, playbackSpeed, csvReplay])

  const activeScenario = useMemo(
    () => getScenarioById(scenarioId),
    [scenarioId],
  )
  const durationS = csvReplay ? csvReplay.durationS : activeScenario.durationS

  // Deterministic full-route KPIs updated instantaneously when geometry/A3 params change
  const currentKpi = useMemo(
    () =>
      simulateDriveTestKpis(
        towers,
        obstacles,
        route,
        activeScenario.durationS,
        config,
      ),
    [towers, obstacles, route, activeScenario.durationS, config],
  )

  // Live measurements for current UE position
  const liveMeasurements = useMemo(
    () => measureAllCells(towers, uePosition, obstacles),
    [towers, uePosition, obstacles],
  )

  const liveServing = useMemo(
    () =>
      liveMeasurements.find((m) => m.towerId === hoState.servingTowerId) ??
      liveMeasurements[0] ??
      null,
    [liveMeasurements, hoState.servingTowerId],
  )

  const liveBestNeighbor = useMemo(
    () =>
      liveMeasurements.find((m) => m.towerId !== liveServing?.towerId) ?? null,
    [liveMeasurements, liveServing],
  )

  // Replay mode active sample lookup
  const activeReplaySample = useMemo(() => {
    if (!csvReplay || csvReplay.samples.length === 0) return null
    const targetS =
      highlightedTimeS !== null ? highlightedTimeS : simTimeMs / 1000
    let best = csvReplay.samples[0]
    for (let i = 0; i < csvReplay.samples.length; i++) {
      if (csvReplay.samples[i].timeS <= targetS) {
        best = csvReplay.samples[i]
      } else {
        break
      }
    }
    return best
  }, [csvReplay, simTimeMs, highlightedTimeS])

  const replayVisibleSamples = useMemo(() => {
    if (!csvReplay) return samples
    const tS = simTimeMs / 1000
    return csvReplay.samples.filter((s) => s.timeS <= tS + 0.001)
  }, [csvReplay, samples, simTimeMs])

  const replayVisibleEvents = useMemo(() => {
    if (!csvReplay) return events
    return csvReplay.events.filter((e) => e.timeMs <= simTimeMs + 1)
  }, [csvReplay, events, simTimeMs])

  const rrcMessages = useMemo(
    () => generateRrcTraceFromEvents(replayVisibleEvents, config),
    [replayVisibleEvents, config],
  )

  const replayTrail = useMemo(() => {
    if (!csvReplay) return undefined
    return csvReplay.samples.map((s) => ({ x: s.ueX, y: s.ueY }))
  }, [csvReplay])

  // Keep UE position synced in CSV Replay mode
  const effectiveUePosition =
    csvReplay && activeReplaySample
      ? { x: activeReplaySample.ueX, y: activeReplaySample.ueY }
      : uePosition

  // Reset current scenario keeping customized towers/obstacles or full scenario reset
  const loadScenario = useCallback((nextScenarioId: string, autoPlay = true) => {
    const next = buildInitialSimulation(nextScenarioId)
    // Sync mutable simulation refs immediately so rAF loop never reads stale scenario state
    simTimeRef.current = 0
    hoStateRef.current = next.hoState
    towersRef.current = next.towers
    obstaclesRef.current = next.obstacles
    routeRef.current = next.route
    configRef.current = next.config
    csvReplayRef.current = null

    setCsvReplay(null)
    setCsvNotice(null)
    setBaselineKpi(null)
    setScenarioId(next.scenario.id)
    setTowers(next.towers)
    setObstacles(next.obstacles)
    setRoute(next.route)
    setConfig(next.config)
    setSelectedTowerId(next.towers[0]?.id ?? null)
    setUePosition(next.uePosition)
    setHoState(next.hoState)
    setSamples(next.samples)
    setEvents(next.events)
    setSimTimeMs(0)
    setHighlightedTimeS(null)
    setIsPlaying(autoPlay)
  }, [])

  // Reset run along current geometry (preserves user-dragged towers/walls & tuned A3 sliders!)
  const resetRunOnCurrentGeometry = useCallback(
    (autoPlay = false) => {
      if (csvReplayRef.current) {
        simTimeRef.current = 0
        setSimTimeMs(0)
        setHighlightedTimeS(null)
        setIsPlaying(autoPlay)
        return
      }
      const startPos = sampleRoutePoint(routeRef.current, 0)
      const freshState = createInitialHandoverState(
        towersRef.current,
        startPos,
        obstaclesRef.current,
        configRef.current,
      )
      const meas = measureAllCells(
        towersRef.current,
        startPos,
        obstaclesRef.current,
      )
      const srv =
        meas.find((m) => m.towerId === freshState.servingTowerId) ??
        meas[0] ??
        null
      const nbr = meas.find((m) => m.towerId !== srv?.towerId) ?? null
      const sinrDb = srv?.sinrDb ?? -20

      simTimeRef.current = 0
      hoStateRef.current = freshState

      setUePosition(startPos)
      setHoState(freshState)
      setSimTimeMs(0)
      setHighlightedTimeS(null)
      setEvents([])
      setSamples([
        {
          timeS: 0,
          ueX: startPos.x,
          ueY: startPos.y,
          servingPci: srv?.pci ?? null,
          servingBand: srv?.band ?? null,
          servingRsrpDbm: srv?.rsrpDbm ?? -140,
          neighborPci: nbr?.pci ?? null,
          neighborRsrpDbm: nbr?.rsrpDbm ?? null,
          sinrDb,
          throughputMbps: srv
            ? estimateThroughputMbps(sinrDb, srv.band, freshState.linkState)
            : 0,
          linkState: freshState.linkState,
          event: null,
        },
      ])
      setIsPlaying(autoPlay)
    },
    [],
  )

  // Deterministic fixed-timestep rAF simulation loop (runs only while RF Simulator mode is active)
  useEffect(() => {
    if (!isPlaying || appMode !== 'simulator') return

    let rafId = 0
    let lastFrameMs = performance.now()
    let accumulatorMs = 0

    const tick = (nowMs: number) => {
      const rawDelta = Math.min(nowMs - lastFrameMs, 100)
      lastFrameMs = nowMs
      accumulatorMs += rawDelta * speedRef.current

      const activeCsv = csvReplayRef.current
      if (activeCsv) {
        const totalMs = activeCsv.durationS * 1000
        const nextTime = Math.min(totalMs, simTimeRef.current + accumulatorMs)
        accumulatorMs = 0
        simTimeRef.current = nextTime
        setSimTimeMs(nextTime)
        if (nextTime >= totalMs) {
          setIsPlaying(false)
          return
        }
        rafId = requestAnimationFrame(tick)
        return
      }

      const totalMs = activeScenario.durationS * 1000
      if (accumulatorMs >= SIM_STEP_MS) {
        let currTime = simTimeRef.current
        let currHo = hoStateRef.current
        let currPos = sampleRoutePoint(
          routeRef.current,
          totalMs > 0 ? currTime / totalMs : 0,
        )
        const addedSamples: TelemetrySample[] = []
        const addedEvents: TelemetryEvent[] = []
        let finished = false

        while (accumulatorMs >= SIM_STEP_MS) {
          accumulatorMs -= SIM_STEP_MS
          currTime = Math.min(totalMs, currTime + SIM_STEP_MS)
          const progress = totalMs > 0 ? currTime / totalMs : 1
          currPos = sampleRoutePoint(routeRef.current, progress)

          const meas = measureAllCells(
            towersRef.current,
            currPos,
            obstaclesRef.current,
          )
          const step = stepHandoverMachine(
            currHo,
            meas,
            SIM_STEP_MS,
            currTime,
            configRef.current,
          )
          currHo = step.nextState

          if (step.event) {
            addedEvents.push(step.event)
          }

          const sinrDb = step.serving?.sinrDb ?? -20
          addedSamples.push({
            timeS: currTime / 1000,
            ueX: currPos.x,
            ueY: currPos.y,
            servingPci: step.serving?.pci ?? null,
            servingBand: step.serving?.band ?? null,
            servingRsrpDbm: step.serving?.rsrpDbm ?? -140,
            neighborPci: step.bestNeighbor?.pci ?? null,
            neighborRsrpDbm: step.bestNeighbor?.rsrpDbm ?? null,
            sinrDb,
            throughputMbps: step.serving
              ? estimateThroughputMbps(sinrDb, step.serving.band, currHo.linkState)
              : 0,
            linkState: currHo.linkState,
            event: step.event?.type ?? null,
          })

          if (currTime >= totalMs) {
            finished = true
            break
          }
        }

        simTimeRef.current = currTime
        hoStateRef.current = currHo
        setSimTimeMs(currTime)
        setUePosition(currPos)
        setHoState(currHo)
        if (addedSamples.length > 0) {
          setSamples((prev) => [...prev, ...addedSamples])
        }
        if (addedEvents.length > 0) {
          setEvents((prev) => [...prev, ...addedEvents])
        }

        if (finished) {
          setIsPlaying(false)
          return
        }
      }

      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying, appMode, activeScenario.durationS])

  const handleTogglePlay = () => {
    const totalMs = durationS * 1000
    if (!isPlaying && simTimeMs >= totalMs - 1) {
      resetRunOnCurrentGeometry(true)
      return
    }
    setIsPlaying((prev) => !prev)
  }

  const handleMoveTower = useCallback((towerId: string, pos: Point2D) => {
    setTowers((prev) =>
      prev.map((t) => (t.id === towerId ? { ...t, x: pos.x, y: pos.y } : t)),
    )
  }, [])

  const handleMoveObstacle = useCallback(
    (obstacleId: string, x: number, y: number) => {
      setObstacles((prev) =>
        prev.map((o) => (o.id === obstacleId ? { ...o, x, y } : o)),
      )
    },
    [],
  )

  const handleMoveUe = useCallback((pos: Point2D) => {
    setIsPlaying(false)
    setUePosition(pos)

    // Evaluate live handover / RLF state at manually dragged position
    const meas = measureAllCells(
      towersRef.current,
      pos,
      obstaclesRef.current,
    )
    const nextTime = simTimeRef.current + SIM_STEP_MS
    const step = stepHandoverMachine(
      hoStateRef.current,
      meas,
      SIM_STEP_MS,
      nextTime,
      configRef.current,
    )
    hoStateRef.current = step.nextState
    setHoState(step.nextState)
  }, [])

  const handleUpdateTower = useCallback(
    (towerId: string, patch: TowerUpdatePatch) => {
      setTowers((prev) =>
        prev.map((t) => (t.id === towerId ? { ...t, ...patch } : t)),
      )
    },
    [],
  )

  const handleConfigChange = useCallback((patch: Partial<HandoverConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }))
  }, [])

  const handleExportCsv = () => {
    const activeSamples = csvReplay ? csvReplay.samples : samples
    const csv = exportTelemetryCsv(activeSamples)
    const filename = `cellscope-${scenarioId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`
    triggerCsvDownload(csv, filename)
  }

  const handleImportCsvFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    try {
      const text = await file.text()
      const parsed = parseTelemetryCsv(text)
      if (parsed.samples.length === 0) {
        setCsvNotice(
          parsed.errors[0] ?? 'Unable to parse any valid telemetry rows.',
        )
        return
      }

      const maxT = Math.max(
        parsed.samples[parsed.samples.length - 1].timeS,
        1,
      )
      const nextReplay: CsvReplayState = {
        filename: file.name,
        samples: parsed.samples,
        events: parsed.events,
        durationS: maxT,
      }
      csvReplayRef.current = nextReplay
      simTimeRef.current = maxT * 1000
      setCsvReplay(nextReplay)
      setSimTimeMs(maxT * 1000)
      setHighlightedTimeS(null)
      setIsPlaying(false)
      setCsvNotice(
        parsed.errors.length > 0
          ? `Loaded ${parsed.samples.length} rows (${parsed.errors.length} skipped).`
          : null,
      )
    } catch {
      setCsvNotice('Failed to read selected CSV file.')
    }
  }

  const servingTowerIdForCanvas = csvReplay
    ? (towers.find((t) => t.pci === activeReplaySample?.servingPci)?.id ?? null)
    : hoState.servingTowerId

  const bestNeighborIdForCanvas = csvReplay
    ? (towers.find((t) => t.pci === activeReplaySample?.neighborPci)?.id ??
      null)
    : (liveBestNeighbor?.towerId ?? null)

  return (
    <div
      className={`instrument-shell ${appMode === 'field' ? 'instrument-shell--field' : ''}`}
    >
      {/* Top Compact Instrument Bar */}
      <header className="instrument-topbar">
        <div className="topbar-left">
          <div className="brand-lockup">
            <span className="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                <rect
                  x="0.75"
                  y="0.75"
                  width="16.5"
                  height="16.5"
                  rx="2"
                  fill="#0b0d10"
                  stroke="#323b48"
                  strokeWidth="1.2"
                />
                <polyline
                  points="2.5,11.5 5.5,11.5 7.2,5.5 9.5,13 11.8,4.5 13.8,9.5 15.5,9.5"
                  stroke="#22d3ee"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <h1 className="brand-title">CellScope</h1>
            <span className="brand-rev">RF-v4</span>
          </div>

          <div className="topbar-divider" />

          {/* Clean Top-Bar Mode Switch: Field Analyzer (default) | RF Simulator */}
          <div
            className="mode-switch"
            role="tablist"
            aria-label="Instrument Mode"
          >
            <button
              type="button"
              id="mode-btn-field"
              role="tab"
              aria-selected={appMode === 'field'}
              className={`mode-switch__btn ${appMode === 'field' ? 'mode-switch__btn--active' : ''}`}
              onClick={() => setAppMode('field')}
            >
              Field Analyzer
            </button>
            <button
              type="button"
              id="mode-btn-simulator"
              role="tab"
              aria-selected={appMode === 'simulator'}
              className={`mode-switch__btn ${appMode === 'simulator' ? 'mode-switch__btn--active' : ''}`}
              onClick={() => setAppMode('simulator')}
            >
              RF Simulator
            </button>
          </div>

          {appMode === 'simulator' && (
            <>
              <div className="topbar-divider" />

              <div className="scenario-picker">
                <label htmlFor="scenario-select" className="field-label-inline">
                  Scenario
                </label>
                <select
                  id="scenario-select"
                  className="instrument-select"
                  value={scenarioId}
                  onChange={(e) => loadScenario(e.target.value, true)}
                >
                  {SCENARIOS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.shortTag})
                    </option>
                  ))}
                </select>
              </div>

              {csvReplay && (
                <div className="replay-pill">
                  <span>CSV REPLAY: {csvReplay.filename}</span>
                  <button
                    type="button"
                    className="hw-btn hw-btn--sm hw-btn--warn"
                    onClick={() => {
                      setCsvReplay(null)
                      setCsvNotice(null)
                      resetRunOnCurrentGeometry(false)
                    }}
                  >
                    Exit
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {appMode === 'field' ? (
          <div className="topbar-field-status mono">
            <span>G-NETTRACK / CSV FAULT DIAGNOSTICS</span>
            <span>·</span>
            <span className="val-green">LOCAL ENGINE</span>
          </div>
        ) : (
          <div className="topbar-controls">
            <div className="sim-clock" aria-label="Simulation Time">
              <span className="sim-clock-label">T</span>
              <span>
                {(simTimeMs / 1000).toFixed(2)}s / {durationS.toFixed(0)}s
              </span>
            </div>

            <button
              type="button"
              id="btn-play-pause"
              className={`hw-btn ${isPlaying ? 'hw-btn--active' : ''}`}
              onClick={handleTogglePlay}
            >
              {isPlaying ? 'Pause' : 'Play'}
            </button>

            <button
              type="button"
              id="btn-reset"
              className="hw-btn"
              onClick={() => resetRunOnCurrentGeometry(false)}
              title="Reset drive-test run keeping current tower & A3 settings"
            >
              Reset
            </button>

            <button
              type="button"
              id="btn-export-csv"
              className="hw-btn"
              onClick={handleExportCsv}
            >
              Export CSV
            </button>

            <button
              type="button"
              id="btn-import-csv"
              className="hw-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              Import CSV
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden-file-input"
              onChange={handleImportCsvFile}
            />
          </div>
        )}
      </header>

      {appMode === 'field' ? (
        <FieldAnalyzer />
      ) : (
        <>
          {csvNotice && (
            <div className="csv-banner" role="alert">
              <span>{csvNotice}</span>
              <button
                type="button"
                className="hw-btn hw-btn--sm"
                onClick={() => setCsvNotice(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Middle Workspace: 2D RF Canvas + Right Inspector Rail */}
          <main className="workspace-middle">
            <RfCanvas
              towers={towers}
              obstacles={obstacles}
              route={route}
              uePosition={effectiveUePosition}
              servingTowerId={servingTowerIdForCanvas}
              bestNeighborId={bestNeighborIdForCanvas}
              measurements={liveMeasurements}
              linkState={
                csvReplay && activeReplaySample
                  ? activeReplaySample.linkState
                  : hoState.linkState
              }
              rlfThresholdDbm={config.rlfThresholdDbm}
              heatmapMode={heatmapMode}
              onHeatmapModeChange={setHeatmapMode}
              selectedTowerId={selectedTowerId}
              onSelectTower={setSelectedTowerId}
              onMoveTower={handleMoveTower}
              onMoveObstacle={handleMoveObstacle}
              onMoveUe={handleMoveUe}
              isReplayMode={csvReplay !== null}
              replayTrail={replayTrail}
            />

            <ControlRail
              towers={towers}
              selectedTowerId={selectedTowerId}
              onSelectTower={setSelectedTowerId}
              onUpdateTower={handleUpdateTower}
              serving={liveServing}
              bestNeighbor={liveBestNeighbor}
              linkState={hoState.linkState}
              uePosition={effectiveUePosition}
              a3TimerMs={hoState.a3TimerMs}
              rlfTimerMs={hoState.rlfTimerMs}
              config={config}
              onConfigChange={handleConfigChange}
              playbackSpeed={playbackSpeed}
              onPlaybackSpeedChange={setPlaybackSpeed}
              isReplayMode={csvReplay !== null}
              replaySample={activeReplaySample}
            />
          </main>

          {/* Bottom Oscilloscope / KPI & A/B Compare / L3 RRC Trace & Event Log Strip */}
          <TelemetryStrip
            samples={replayVisibleSamples}
            events={replayVisibleEvents}
            rrcMessages={rrcMessages}
            scenarioId={scenarioId}
            rlfThresholdDbm={config.rlfThresholdDbm}
            durationS={durationS}
            currentTimeS={simTimeMs / 1000}
            isPlaying={isPlaying}
            highlightedTimeS={highlightedTimeS}
            onHighlightTime={setHighlightedTimeS}
            currentKpi={currentKpi}
            baselineKpi={baselineKpi}
            onPinBaseline={() => setBaselineKpi(currentKpi)}
            onClearBaseline={() => setBaselineKpi(null)}
          />
        </>
      )}
    </div>
  )
}

export default App
