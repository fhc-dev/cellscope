import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  FieldAnalyzer,
  type FieldViewUrlState,
} from './components/FieldAnalyzer'
import {
  buildShareUrl,
  readWindowUrlState,
  replaceWindowUrlState,
  type CellScopeUrlState,
} from './lib/urlState'

const SimulatorWorkspace = lazy(
  () => import('./components/SimulatorWorkspace'),
)

export type AppMode = 'field' | 'simulator'

const URL_SYNC_DEBOUNCE_MS = 150
const COPIED_RESET_MS = 1800

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to legacy textarea copy fallback
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

export function App() {
  const initialUrlState = useMemo(() => readWindowUrlState(), [])

  const [appMode, setAppMode] = useState<AppMode>(
    initialUrlState.tab ?? 'field',
  )
  const [fieldView, setFieldView] = useState<FieldViewUrlState>(() => ({
    metric: initialUrlState.metric ?? 'rsrp',
    fault: initialUrlState.fault ?? null,
    sample: initialUrlState.sample ?? 0,
  }))
  const [shareCopied, setShareCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)

  const handleFieldViewChange = useCallback((next: FieldViewUrlState) => {
    setFieldView((prev) =>
      prev.metric === next.metric &&
      prev.fault === next.fault &&
      prev.sample === next.sample
        ? prev
        : next,
    )
  }, [])

  const currentUrlState: CellScopeUrlState = useMemo(() => {
    if (appMode === 'simulator') {
      return { tab: 'simulator' }
    }
    return {
      tab: 'field',
      metric: fieldView.metric,
      fault: fieldView.fault,
      sample: fieldView.sample,
    }
  }, [appMode, fieldView])

  // Debounced URL query sync via history.replaceState (~150ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      replaceWindowUrlState(currentUrlState)
    }, URL_SYNC_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [currentUrlState])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  const handleShareView = useCallback(async () => {
    replaceWindowUrlState(currentUrlState)
    const shareUrl =
      typeof window !== 'undefined'
        ? buildShareUrl(window.location.href, currentUrlState)
        : ''
    if (!shareUrl) return

    const copied = await copyTextToClipboard(shareUrl)
    if (copied) {
      setShareCopied(true)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setShareCopied(false)
        copiedTimerRef.current = null
      }, COPIED_RESET_MS)
    }
  }, [currentUrlState])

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

      <button
        type="button"
        id="btn-share-view"
        className={`hw-btn hw-btn--sm share-view-btn ${shareCopied ? 'share-view-btn--copied' : ''}`}
        onClick={() => void handleShareView()}
        title="Copy shareable link to current view state"
      >
        {shareCopied ? 'Copied!' : 'Share View'}
      </button>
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

      <FieldAnalyzer
        initialMetric={initialUrlState.metric}
        initialFault={initialUrlState.fault}
        initialSample={initialUrlState.sample}
        onViewStateChange={handleFieldViewChange}
      />
    </div>
  )
}

export default App
