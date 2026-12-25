import type { FieldDriveLog } from './fieldLogParser'
import { getFaultGuidance, type FaultGuidance } from './faultGuidance'
import type { FieldKpiSummary, RfFaultEvent } from './rfDiagnostics'

export type ReportParseMode = 'worker' | 'sync' | 'preset'

export interface DiagnosticReportLogMeta {
  fileName: string
  sampleCount: number
  sourceFormat?: string
  parseMode?: ReportParseMode
  parseDurationMs?: number | null
  generatedAtIso?: string
}

export interface DiagnosticReportSummary {
  totalDistanceKm: number
  durationS: number
  meanRsrpDbm: number
  minRsrpDbm: number
  p10RsrpDbm?: number
  meanSinrDb: number | null
  minSinrDb: number | null
  p10SinrDb?: number | null
  meanDlMbps: number | null
  handoverCount: number
  pingPongCount?: number
  pingPongRatePct?: number
  faultCounts?: FieldKpiSummary['faultCounts']
}

export interface EnrichedReportFault extends RfFaultEvent {
  userImpact: FaultGuidance['userImpact']
  recommendedAction: FaultGuidance['recommendedAction']
}

export interface DiagnosticJsonReportPayload {
  schema: 'cellscope-diagnostic-report-v1'
  generatedAt: string
  logMeta: {
    fileName: string
    sampleCount: number
    sourceFormat: string
    parseMode: ReportParseMode
    parseDurationMs: number | null
  }
  summary: DiagnosticReportSummary
  faults: EnrichedReportFault[]
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/**
 * Derives a DiagnosticReportSummary (including exact min RSRP and min SINR)
 * from a parsed FieldDriveLog and its FieldKpiSummary.
 */
export function buildReportSummaryFromLog(
  log: FieldDriveLog,
  kpis: FieldKpiSummary,
): DiagnosticReportSummary {
  let minRsrpDbm = kpis.meanRsrpDbm
  let minSinrDb: number | null = null

  if (log.samples.length > 0) {
    minRsrpDbm = log.samples[0].rsrpDbm
    for (let i = 0; i < log.samples.length; i++) {
      const s = log.samples[i]
      if (s.rsrpDbm < minRsrpDbm) minRsrpDbm = s.rsrpDbm
      if (s.sinrDb !== null) {
        if (minSinrDb === null || s.sinrDb < minSinrDb) {
          minSinrDb = s.sinrDb
        }
      }
    }
  }

  return {
    totalDistanceKm: kpis.totalDistanceKm,
    durationS: kpis.durationS,
    meanRsrpDbm: kpis.meanRsrpDbm,
    minRsrpDbm: round1(minRsrpDbm),
    p10RsrpDbm: kpis.p10RsrpDbm,
    meanSinrDb: kpis.meanSinrDb,
    minSinrDb: minSinrDb !== null ? round1(minSinrDb) : null,
    p10SinrDb: kpis.p10SinrDb,
    meanDlMbps: kpis.meanDlMbps,
    handoverCount: kpis.handoverCount,
    pingPongCount: kpis.pingPongCount,
    pingPongRatePct: kpis.pingPongRatePct,
    faultCounts: kpis.faultCounts,
  }
}

function formatParseModeLine(logMeta: DiagnosticReportLogMeta): string {
  const modeLabel =
    logMeta.parseMode === 'worker'
      ? 'Web Worker'
      : logMeta.parseMode === 'sync'
        ? 'Synchronous Fallback'
        : 'Built-in Sample Preset'
  if (
    typeof logMeta.parseDurationMs === 'number' &&
    Number.isFinite(logMeta.parseDurationMs)
  ) {
    const dur =
      logMeta.parseDurationMs < 1
        ? `${logMeta.parseDurationMs.toFixed(1)} ms`
        : `${Math.round(logMeta.parseDurationMs)} ms`
    return `${modeLabel} (${dur})`
  }
  return modeLabel
}

function formatMetricsInline(metrics: Record<string, number | string>): string {
  const entries = Object.entries(metrics)
  if (entries.length === 0) return 'N/A'
  return entries.map(([k, v]) => `\`${k}=${v}\``).join(', ')
}

/**
 * Formats a clean, shareable Markdown RF diagnostic report suitable for
 * engineering tickets, post-drive reviews, and non-RF stakeholders.
 */
export function buildDiagnosticMarkdownReport(
  logMeta: DiagnosticReportLogMeta,
  summary: DiagnosticReportSummary,
  faults: readonly RfFaultEvent[],
): string {
  const generatedAt = logMeta.generatedAtIso ?? new Date().toISOString()
  const sinrCell =
    summary.meanSinrDb !== null
      ? `${summary.meanSinrDb.toFixed(1)} dB avg / ${
          summary.minSinrDb !== null ? summary.minSinrDb.toFixed(1) : 'N/A'
        } dB min`
      : 'N/A'
  const dlCell =
    summary.meanDlMbps !== null ? `${summary.meanDlMbps.toFixed(1)} Mbps` : 'N/A'
  const hoCell =
    summary.pingPongRatePct !== undefined
      ? `${summary.handoverCount} (${summary.pingPongRatePct.toFixed(0)}% ping-pong)`
      : `${summary.handoverCount}`

  const lines: string[] = [
    '# CellScope RF Diagnostic Report',
    '',
    `- **Log File:** \`${logMeta.fileName}\``,
    `- **Samples:** ${logMeta.sampleCount.toLocaleString()}`,
    `- **Parse Mode / Duration:** ${formatParseModeLine(logMeta)}`,
    `- **Generated:** ${generatedAt}`,
    '',
    '## KPI Summary',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Drive Distance / Duration | ${summary.totalDistanceKm.toFixed(2)} km / ${Math.round(summary.durationS)} s |`,
    `| RSRP (Avg / Min) | ${summary.meanRsrpDbm.toFixed(1)} dBm / ${summary.minRsrpDbm.toFixed(1)} dBm |`,
    `| SINR (Avg / Min) | ${sinrCell} |`,
    `| Avg DL Throughput | ${dlCell} |`,
    `| Handover Count | ${hoCell} |`,
    `| Detected Faults | ${faults.length} |`,
    '',
    '## Detected RF Faults',
    '',
  ]

  if (faults.length === 0) {
    lines.push(
      'No RF faults exceeded the automated detection thresholds in this drive-test log.',
    )
    lines.push('')
    return lines.join('\n')
  }

  faults.forEach((fault, idx) => {
    const guidance = getFaultGuidance(fault)
    const sev = fault.severity === 'critical' ? 'CRITICAL' : 'WARNING'
    const timeSpan =
      fault.endTime > fault.startTime
        ? `${fault.startTime.toFixed(0)}s–${fault.endTime.toFixed(0)}s`
        : `${fault.startTime.toFixed(0)}s`

    lines.push(
      `### ${idx + 1}. [${sev}] ${fault.label} (PCI-${fault.servingPci})`,
    )
    lines.push('')
    lines.push(
      `- **Timestamp:** ${timeSpan} (samples #${fault.startIdx}–#${fault.endIdx})`,
    )
    lines.push(
      `- **Coordinates:** ${fault.lat.toFixed(5)}, ${fault.lon.toFixed(5)}`,
    )
    lines.push(`- **Metrics:** ${formatMetricsInline(fault.metrics)}`)
    lines.push(`- **User Impact:** ${guidance.userImpact}`)
    lines.push(`- **Recommended Action:** ${guidance.recommendedAction}`)
    lines.push(`- **Technical Root Cause:** ${fault.rootCause}`)
    lines.push('')
  })

  return lines.join('\n')
}

/**
 * Formats a structured JSON diagnostic report embedding plain-English
 * User Impact and Recommended Action guidance on every fault entry.
 */
export function buildDiagnosticJsonReport(
  logMeta: DiagnosticReportLogMeta,
  summary: DiagnosticReportSummary,
  faults: readonly RfFaultEvent[],
): string {
  const generatedAt = logMeta.generatedAtIso ?? new Date().toISOString()

  const payload: DiagnosticJsonReportPayload = {
    schema: 'cellscope-diagnostic-report-v1',
    generatedAt,
    logMeta: {
      fileName: logMeta.fileName,
      sampleCount: logMeta.sampleCount,
      sourceFormat: logMeta.sourceFormat ?? 'unknown',
      parseMode: logMeta.parseMode ?? 'preset',
      parseDurationMs: logMeta.parseDurationMs ?? null,
    },
    summary,
    faults: faults.map((fault) => {
      const guidance = getFaultGuidance(fault)
      return {
        ...fault,
        userImpact: guidance.userImpact,
        recommendedAction: guidance.recommendedAction,
      }
    }),
  }

  return JSON.stringify(payload, null, 2)
}

export function buildReportFilename(
  ext: 'md' | 'json',
  date: Date = new Date(),
): string {
  const isoDate = date.toISOString().slice(0, 10)
  return `cellscope-report-${isoDate}.${ext}`
}
