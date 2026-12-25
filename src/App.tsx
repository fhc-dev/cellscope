import { Suspense, lazy, useState } from 'react'
import { FieldAnalyzer } from './components/FieldAnalyzer'

const SimulatorWorkspace = lazy(
  () => import('./components/SimulatorWorkspace'),
)

export type AppMode = 'field' | 'simulator'

export function App() {
  const [appMode, setAppMode] = useState<AppMode>('field')

  const brandAndModeSwitch = (
    <>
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
      <div className="mode-switch" role="tablist" aria-label="Instrument Mode">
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
    </>
  )

  if (appMode === 'simulator') {
    return (
      <Suspense
        fallback={
          <div className="instrument-shell instrument-shell--field">
            <header className="instrument-topbar">
              <div className="topbar-left">{brandAndModeSwitch}</div>
              <div className="topbar-field-status mono">
                LOADING RF SIMULATOR…
              </div>
            </header>
            <div className="sim-loading-fallback mono" role="status">
              <span className="sim-loading-dot" aria-hidden="true" />
              <span>Initializing 3GPP RF Simulator &amp; L3 RRC Engine…</span>
            </div>
          </div>
        }
      >
        <SimulatorWorkspace brandAndModeSwitch={brandAndModeSwitch} />
      </Suspense>
    )
  }

  return (
    <div className="instrument-shell instrument-shell--field">
      {/* Top Compact Instrument Bar */}
      <header className="instrument-topbar">
        <div className="topbar-left">{brandAndModeSwitch}</div>
        <div className="topbar-field-status mono">
          <span>G-NETTRACK / CSV FAULT DIAGNOSTICS</span>
          <span>·</span>
          <span className="val-green">LOCAL ENGINE</span>
        </div>
      </header>

      <FieldAnalyzer />
    </div>
  )
}

export default App
