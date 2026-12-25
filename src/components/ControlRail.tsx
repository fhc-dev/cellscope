import {
  BAND_LIST,
  BAND_PRESETS,
  DEFAULT_FRONT_TO_BACK_DB,
  estimateThroughputMbps,
  getDefaultBeamwidthDeg,
  type AntennaPattern,
  type BandId,
  type CellMeasurement,
  type CellTower,
  type HandoverConfig,
  type LinkState,
  type Point2D,
} from '../lib/rfEngine'

export type TowerUpdatePatch = Partial<
  Pick<
    CellTower,
    'band' | 'txPowerDbm' | 'antennaPattern' | 'azimuthDeg' | 'beamwidthDeg'
  >
>

interface ControlRailProps {
  towers: readonly CellTower[]
  selectedTowerId: string | null
  onSelectTower: (towerId: string) => void
  onUpdateTower: (towerId: string, patch: TowerUpdatePatch) => void
  serving: CellMeasurement | null
  bestNeighbor: CellMeasurement | null
  linkState: LinkState
  uePosition: Point2D
  a3TimerMs: number
  rlfTimerMs: number
  config: HandoverConfig
  onConfigChange: (patch: Partial<HandoverConfig>) => void
  playbackSpeed: number
  onPlaybackSpeedChange: (speed: number) => void
  isReplayMode: boolean
  replaySample?: {
    servingPci: number | null
    servingRsrpDbm: number
    neighborPci: number | null
    neighborRsrpDbm: number | null
    sinrDb: number
    throughputMbps: number
    linkState: LinkState
  } | null
}

function getRsrpColorClass(rsrpDbm: number, rlfThresholdDbm: number): string {
  if (rsrpDbm < rlfThresholdDbm) return 'val-red'
  if (rsrpDbm < -96) return 'val-amber'
  if (rsrpDbm < -82) return 'val-green'
  return 'val-cyan'
}

function getSinrColorClass(sinrDb: number): string {
  if (sinrDb < 0) return 'val-red'
  if (sinrDb < 8) return 'val-amber'
  if (sinrDb < 16) return 'val-green'
  return 'val-cyan'
}

function getThroughputColorClass(mbps: number): string {
  if (mbps <= 0) return 'val-red'
  if (mbps < 45) return 'val-amber'
  if (mbps < 250) return 'val-green'
  return 'val-cyan'
}

export function ControlRail({
  towers,
  selectedTowerId,
  onSelectTower,
  onUpdateTower,
  serving,
  bestNeighbor,
  linkState,
  uePosition,
  a3TimerMs,
  rlfTimerMs,
  config,
  onConfigChange,
  playbackSpeed,
  onPlaybackSpeedChange,
  isReplayMode,
  replaySample,
}: ControlRailProps) {
  const selectedTower =
    towers.find((t) => t.id === selectedTowerId) ?? towers[0] ?? null
  const selectedBand = selectedTower ? BAND_PRESETS[selectedTower.band] : null
  const selectedPattern: AntennaPattern =
    selectedTower?.antennaPattern ?? 'omni'
  const selectedAzimuth = Math.round(selectedTower?.azimuthDeg ?? 0)
  const selectedBeamwidth = selectedTower
    ? (selectedTower.beamwidthDeg ?? getDefaultBeamwidthDeg(selectedTower.band))
    : 120
  const selectedFrontToBack =
    selectedTower?.frontToBackDb ?? DEFAULT_FRONT_TO_BACK_DB

  const activeLinkState =
    isReplayMode && replaySample ? replaySample.linkState : linkState
  const displayServingPci =
    isReplayMode && replaySample
      ? replaySample.servingPci
      : (serving?.pci ?? null)
  const displayServingBand =
    !isReplayMode && serving ? BAND_PRESETS[serving.band].shortLabel : 'CSV LOG'
  const displayServingRsrp =
    isReplayMode && replaySample
      ? replaySample.servingRsrpDbm
      : (serving?.rsrpDbm ?? -140)
  const displaySinr =
    isReplayMode && replaySample
      ? replaySample.sinrDb
      : (serving?.sinrDb ?? -20)
  const displayThroughputMbps =
    isReplayMode && replaySample
      ? replaySample.throughputMbps
      : serving
        ? estimateThroughputMbps(serving.sinrDb, serving.band, activeLinkState)
        : 0
  const displayNeighborPci =
    isReplayMode && replaySample
      ? replaySample.neighborPci
      : (bestNeighbor?.pci ?? null)
  const displayNeighborRsrp =
    isReplayMode && replaySample
      ? replaySample.neighborRsrpDbm
      : (bestNeighbor?.rsrpDbm ?? null)

  const a3ProgressPct =
    config.tttMs > 0 ? Math.min(100, (a3TimerMs / config.tttMs) * 100) : 0
  const rlfProgressPct =
    config.t310Ms > 0 ? Math.min(100, (rlfTimerMs / config.t310Ms) * 100) : 0

  return (
    <aside className="inspector-rail" aria-label="RF Telemetry and Controls">
      {/* Live Numeric Telemetry Block */}
      <div className="rail-section">
        <div className="rail-header">
          <h2 className="rail-title">Live UE Telemetry</h2>
          <span className={`link-badge link-badge--${activeLinkState}`}>
            <span className="link-badge__dot" />
            {activeLinkState}
          </span>
        </div>

        <div className="telemetry-grid">
          <div className="metric-cell">
            <div className="metric-label">Serving Cell</div>
            <div className="metric-value val-cyan">
              {displayServingPci !== null ? `PCI-${displayServingPci}` : 'NONE'}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">Band / Carrier</div>
            <div className="metric-value metric-value--sm">
              {displayServingBand}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">Serving RSRP</div>
            <div
              className={`metric-value ${getRsrpColorClass(
                displayServingRsrp,
                config.rlfThresholdDbm,
              )}`}
            >
              {displayServingRsrp.toFixed(1)}
              <span className="metric-unit">dBm</span>
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">DL SINR</div>
            <div className={`metric-value ${getSinrColorClass(displaySinr)}`}>
              {displaySinr >= 0 ? '+' : ''}
              {displaySinr.toFixed(1)}
              <span className="metric-unit">dB</span>
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">DL Throughput</div>
            <div
              id="telemetry-dl-throughput"
              className={`metric-value ${getThroughputColorClass(displayThroughputMbps)}`}
            >
              {displayThroughputMbps.toFixed(1)}
              <span className="metric-unit">Mbps</span>
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-label">
              Best Neighbor{' '}
              {displayNeighborPci !== null ? `(${displayNeighborPci})` : ''}
            </div>
            <div className="metric-value metric-value--sm val-amber">
              {displayNeighborRsrp !== null
                ? `${displayNeighborRsrp.toFixed(1)} dBm`
                : '—'}
            </div>
          </div>

          <div className="metric-cell metric-cell--wide">
            <span className="metric-label">UE Coordinates</span>
            <span className="metric-value metric-value--sm">
              {uePosition.x.toFixed(1)}m, {uePosition.y.toFixed(1)}m
            </span>
          </div>
        </div>

        {!isReplayMode && (a3TimerMs > 0 || rlfTimerMs > 0) && (
          <div className="timer-strip">
            {a3TimerMs > 0 && (
              <div>
                <div className="timer-row">
                  <span className="val-amber">A3 TTT TIMER</span>
                  <span>
                    {Math.round(a3TimerMs)} / {config.tttMs} ms
                  </span>
                </div>
                <div className="timer-bar-track">
                  <div
                    className="timer-bar-fill timer-bar-fill--amber"
                    style={{ width: `${a3ProgressPct}%` }}
                  />
                </div>
              </div>
            )}

            {rlfTimerMs > 0 && (
              <div>
                <div className="timer-row">
                  <span className="val-red">T310 RLF TIMER</span>
                  <span>
                    {Math.round(rlfTimerMs)} / {config.t310Ms} ms
                  </span>
                </div>
                <div className="timer-bar-track">
                  <div
                    className="timer-bar-fill timer-bar-fill--red"
                    style={{ width: `${rlfProgressPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3GPP Event A3 & RLF Parameters */}
      <div className="rail-section">
        <div className="rail-header">
          <h2 className="rail-title">3GPP Event A3 &amp; RLF</h2>
          <span className="mono" style={{ fontSize: 10, color: '#8b95a5' }}>
            Margin +{(config.a3OffsetDb + config.hysteresisDb).toFixed(1)} dB
          </span>
        </div>

        <div className="control-list">
          <label className="slider-field" htmlFor="slider-a3-offset">
            <div className="slider-header">
              <span className="slider-name">A3 Offset</span>
              <span className="slider-val">
                {config.a3OffsetDb.toFixed(1)} dB
              </span>
            </div>
            <input
              id="slider-a3-offset"
              type="range"
              className="hw-range"
              min={0}
              max={10}
              step={0.5}
              value={config.a3OffsetDb}
              disabled={isReplayMode}
              onChange={(e) =>
                onConfigChange({ a3OffsetDb: Number(e.target.value) })
              }
            />
          </label>

          <label className="slider-field" htmlFor="slider-hysteresis">
            <div className="slider-header">
              <span className="slider-name">Hysteresis</span>
              <span className="slider-val">
                {config.hysteresisDb.toFixed(1)} dB
              </span>
            </div>
            <input
              id="slider-hysteresis"
              type="range"
              className="hw-range"
              min={0}
              max={8}
              step={0.5}
              value={config.hysteresisDb}
              disabled={isReplayMode}
              onChange={(e) =>
                onConfigChange({ hysteresisDb: Number(e.target.value) })
              }
            />
          </label>

          <label className="slider-field" htmlFor="slider-ttt">
            <div className="slider-header">
              <span className="slider-name">Time-to-Trigger (TTT)</span>
              <span className="slider-val">{config.tttMs} ms</span>
            </div>
            <input
              id="slider-ttt"
              type="range"
              className="hw-range"
              min={0}
              max={1280}
              step={40}
              value={config.tttMs}
              disabled={isReplayMode}
              onChange={(e) =>
                onConfigChange({ tttMs: Number(e.target.value) })
              }
            />
          </label>

          <label className="slider-field" htmlFor="slider-rlf">
            <div className="slider-header">
              <span className="slider-name">RLF Threshold</span>
              <span className="slider-val val-red">
                {config.rlfThresholdDbm} dBm
              </span>
            </div>
            <input
              id="slider-rlf"
              type="range"
              className="hw-range"
              min={-120}
              max={-95}
              step={1}
              value={config.rlfThresholdDbm}
              onChange={(e) =>
                onConfigChange({ rlfThresholdDbm: Number(e.target.value) })
              }
            />
          </label>

          <label className="slider-field" htmlFor="slider-speed">
            <div className="slider-header">
              <span className="slider-name">Drive Speed</span>
              <span className="slider-val">{playbackSpeed.toFixed(2)}×</span>
            </div>
            <input
              id="slider-speed"
              type="range"
              className="hw-range"
              min={0.25}
              max={4}
              step={0.25}
              value={playbackSpeed}
              onChange={(e) => onPlaybackSpeedChange(Number(e.target.value))}
            />
          </label>
        </div>
      </div>

      {/* Selected Tower RF Configuration */}
      {selectedTower && selectedBand && (
        <div className="rail-section">
          <div className="rail-header">
            <h2 className="rail-title">Cell Site Transmitter</h2>
            <span className="mono" style={{ fontSize: 10, color: '#8b95a5' }}>
              ({selectedTower.x.toFixed(0)}, {selectedTower.y.toFixed(0)})m
            </span>
          </div>

          <div className="tower-tabs" role="tablist" aria-label="Cell Towers">
            {towers.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === selectedTower.id}
                className={`tower-tab ${t.id === selectedTower.id ? 'tower-tab--selected' : ''}`}
                onClick={() => onSelectTower(t.id)}
              >
                PCI-{t.pci}
              </button>
            ))}
          </div>

          <div
            className="band-switcher"
            role="group"
            aria-label="Selected Tower Band"
          >
            {BAND_LIST.map((band) => (
              <button
                key={band.id}
                type="button"
                id={`band-btn-${band.id}`}
                className={`band-btn ${selectedTower.band === band.id ? 'band-btn--active' : ''}`}
                disabled={isReplayMode}
                onClick={() =>
                  onUpdateTower(selectedTower.id, {
                    band: band.id as BandId,
                    txPowerDbm: band.defaultTxPowerDbm,
                    beamwidthDeg: getDefaultBeamwidthDeg(band.id as BandId),
                  })
                }
              >
                {band.shortLabel}
              </button>
            ))}
          </div>

          {/* Antenna Pattern [ Omni | Sector ] */}
          <div className="pattern-row">
            <span className="slider-name">Antenna</span>
            <div
              className="pattern-switcher"
              role="group"
              aria-label="Antenna Pattern"
            >
              <button
                type="button"
                id="pattern-btn-omni"
                className={`band-btn ${selectedPattern === 'omni' ? 'band-btn--active' : ''}`}
                disabled={isReplayMode}
                onClick={() =>
                  onUpdateTower(selectedTower.id, { antennaPattern: 'omni' })
                }
              >
                Omni
              </button>
              <button
                type="button"
                id="pattern-btn-sector"
                className={`band-btn ${selectedPattern === 'sector' ? 'band-btn--active' : ''}`}
                disabled={isReplayMode}
                onClick={() =>
                  onUpdateTower(selectedTower.id, {
                    antennaPattern: 'sector',
                    azimuthDeg: selectedTower.azimuthDeg ?? 0,
                    beamwidthDeg:
                      selectedTower.beamwidthDeg ??
                      getDefaultBeamwidthDeg(selectedTower.band),
                  })
                }
              >
                Sector
              </button>
            </div>
          </div>

          <div className="control-list">
            {selectedPattern === 'sector' && (
              <label className="slider-field" htmlFor="slider-azimuth">
                <div className="slider-header">
                  <span className="slider-name">
                    Azimuth{' '}
                    <span
                      className="mono"
                      style={{ fontSize: 10, color: '#8b95a5' }}
                    >
                      (BW {selectedBeamwidth}° · F/B {selectedFrontToBack}dB)
                    </span>
                  </span>
                  <span className="slider-val val-cyan">{selectedAzimuth}°</span>
                </div>
                <input
                  id="slider-azimuth"
                  type="range"
                  className="hw-range"
                  min={0}
                  max={359}
                  step={5}
                  value={selectedAzimuth}
                  disabled={isReplayMode}
                  onChange={(e) =>
                    onUpdateTower(selectedTower.id, {
                      azimuthDeg: Number(e.target.value),
                    })
                  }
                />
              </label>
            )}

            <label className="slider-field" htmlFor="slider-tx-power">
              <div className="slider-header">
                <span className="slider-name">
                  Tx Power (PCI-{selectedTower.pci})
                </span>
                <span className="slider-val">{selectedTower.txPowerDbm} dBm</span>
              </div>
              <input
                id="slider-tx-power"
                type="range"
                className="hw-range"
                min={20}
                max={50}
                step={1}
                value={selectedTower.txPowerDbm}
                disabled={isReplayMode}
                onChange={(e) =>
                  onUpdateTower(selectedTower.id, {
                    txPowerDbm: Number(e.target.value),
                  })
                }
              />
            </label>
          </div>

          <div className="rf-spec-row">
            <div className="spec-chip">
              <div className="spec-chip__k">BW</div>
              <div className="spec-chip__v">{selectedBand.bandwidthMhz} MHz</div>
            </div>
            <div className="spec-chip">
              <div className="spec-chip__k">PL0 / n</div>
              <div className="spec-chip__v">
                {selectedBand.pl0Db}/{selectedBand.pathLossExponent.toFixed(1)}
              </div>
            </div>
            <div className="spec-chip">
              <div className="spec-chip__k">Wall ×</div>
              <div className="spec-chip__v">
                {selectedBand.wallLossMultiplier.toFixed(2)}×
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
