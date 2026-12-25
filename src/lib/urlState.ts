export type UrlTab = 'field' | 'simulator'
export type UrlMetric = 'rsrp' | 'sinr' | 'dl' | 'pci'

export interface CellScopeUrlState {
  tab?: UrlTab
  metric?: UrlMetric
  fault?: string | null
  sample?: number | null
}

const VALID_TABS = new Set<UrlTab>(['field', 'simulator'])
const VALID_METRICS = new Set<UrlMetric>(['rsrp', 'sinr', 'dl', 'pci'])
const FAULT_PARAM_RE = /^[a-zA-Z0-9_-]{1,64}$/
const SAMPLE_PARAM_RE = /^\d{1,8}$/
const MAX_SAMPLE_INDEX = 10_000_000

function parseTab(raw: string | null): UrlTab | undefined {
  if (!raw) return undefined
  const normalized = raw.trim().toLowerCase()
  return VALID_TABS.has(normalized as UrlTab)
    ? (normalized as UrlTab)
    : undefined
}

function parseMetric(raw: string | null): UrlMetric | undefined {
  if (!raw) return undefined
  const normalized = raw.trim().toLowerCase()
  return VALID_METRICS.has(normalized as UrlMetric)
    ? (normalized as UrlMetric)
    : undefined
}

function parseFault(raw: string | null): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  return FAULT_PARAM_RE.test(trimmed) ? trimmed : undefined
}

function parseSample(raw: string | null): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!SAMPLE_PARAM_RE.test(trimmed)) return undefined
  const value = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_SAMPLE_INDEX) {
    return undefined
  }
  return value
}

/**
 * Safely decodes CellScope view state from a URL search string (e.g. window.location.search).
 * Unknown, malformed, or out-of-range query params are silently ignored.
 */
export function parseUrlState(search: string): CellScopeUrlState {
  if (!search || typeof search !== 'string') return {}

  const normalized = search.startsWith('?') ? search.slice(1) : search
  if (!normalized) return {}

  let params: URLSearchParams
  try {
    params = new URLSearchParams(normalized)
  } catch {
    return {}
  }

  const result: CellScopeUrlState = {}

  const tab = parseTab(params.get('tab'))
  if (tab) result.tab = tab

  const metric = parseMetric(params.get('metric'))
  if (metric) result.metric = metric

  const fault = parseFault(params.get('fault'))
  if (fault !== undefined) result.fault = fault

  const sample = parseSample(params.get('sample'))
  if (sample !== undefined) result.sample = sample

  return result
}

function applyStateToSearchParams(
  params: URLSearchParams,
  state: CellScopeUrlState,
): void {
  params.delete('tab')
  params.delete('metric')
  params.delete('fault')
  params.delete('sample')

  if (state.tab && VALID_TABS.has(state.tab)) {
    params.set('tab', state.tab)
  }

  // Only include field-analyzer view params when not explicitly on simulator tab
  if (state.tab !== 'simulator') {
    if (state.metric && VALID_METRICS.has(state.metric)) {
      params.set('metric', state.metric)
    }

    if (
      typeof state.fault === 'string' &&
      FAULT_PARAM_RE.test(state.fault.trim())
    ) {
      params.set('fault', state.fault.trim())
    }

    if (
      typeof state.sample === 'number' &&
      Number.isInteger(state.sample) &&
      state.sample >= 0 &&
      state.sample <= MAX_SAMPLE_INDEX
    ) {
      params.set('sample', String(state.sample))
    }
  }
}

/**
 * Encodes CellScope view state into a canonical query string (leading `?`, or `''` if empty).
 */
export function serializeUrlState(state: CellScopeUrlState): string {
  const params = new URLSearchParams()
  applyStateToSearchParams(params, state)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

/**
 * Builds a complete shareable URL from a base href while preserving origin, pathname,
 * hash, and any unrelated external query parameters.
 */
export function buildShareUrl(
  baseHref: string,
  state: CellScopeUrlState,
): string {
  const url = new URL(baseHref)
  applyStateToSearchParams(url.searchParams, state)
  return url.toString()
}

export function readWindowUrlState(): CellScopeUrlState {
  if (typeof window === 'undefined') return {}
  return parseUrlState(window.location.search)
}

export function replaceWindowUrlState(state: CellScopeUrlState): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  try {
    const nextHref = buildShareUrl(window.location.href, state)
    if (nextHref !== window.location.href) {
      window.history.replaceState(null, '', nextHref)
    }
  } catch {
    // Ignore history restrictions in sandboxed iframes / non-standard origins
  }
}
