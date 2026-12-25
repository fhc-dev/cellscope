import { describe, expect, it } from 'vitest'
import { getFaultGuidance } from '../faultGuidance'
import {
  buildDiagnosticJsonReport,
  buildDiagnosticMarkdownReport,
  buildReportFilename,
  buildReportSummaryFromLog,
  type DiagnosticJsonReportPayload,
} from '../reportExport'
import {
  analyzeFieldDriveLog,
  type RfFaultEvent,
  type RfFaultType,
} from '../rfDiagnostics'
import { SAMPLE_FIELD_TRACES } from '../sampleFieldLogs'

const ALL_FAULT_TYPES: RfFaultType[] = [
  'COVERAGE_HOLE',
  'PILOT_POLLUTION',
  'PING_PONG',
  'TOO_LATE_HO',
]

describe('Plain-English Fault Guidance (faultGuidance.ts)', () => {
  it('returns concise, distinct User Impact and Recommended Action for all 4 RF fault types', () => {
    const impacts = new Set<string>()
    const actions = new Set<string>()

    for (const type of ALL_FAULT_TYPES) {
      const fromType = getFaultGuidance(type)
      const fromFaultObj = getFaultGuidance({ type })

      expect(fromFaultObj).toEqual(fromType)
      expect(fromType.userImpact.length).toBeGreaterThan(20)
      expect(fromType.recommendedAction.length).toBeGreaterThan(20)
      impacts.add(fromType.userImpact)
      actions.add(fromType.recommendedAction)
    }

    expect(impacts.size).toBe(4)
    expect(actions.size).toBe(4)
  })
})

describe('Diagnostic Report Export (reportExport.ts)', () => {
  const sampleTrace = SAMPLE_FIELD_TRACES[0]
  const analysis = analyzeFieldDriveLog(sampleTrace.log)
  const summary = buildReportSummaryFromLog(sampleTrace.log, analysis.kpis)

  it('derives accurate min RSRP and min SINR in buildReportSummaryFromLog', () => {
    const expectedMinRsrp = Math.min(
      ...sampleTrace.log.samples.map((s) => s.rsrpDbm),
    )
    const sinrValues = sampleTrace.log.samples
      .map((s) => s.sinrDb)
      .filter((v): v is number => v !== null)
    const expectedMinSinr = Math.min(...sinrValues)

    expect(summary.minRsrpDbm).toBeCloseTo(expectedMinRsrp, 1)
    expect(summary.minSinrDb).toBeCloseTo(expectedMinSinr, 1)
    expect(summary.meanRsrpDbm).toBe(analysis.kpis.meanRsrpDbm)
    expect(summary.handoverCount).toBe(analysis.kpis.handoverCount)
  })

  it('formats a complete Markdown diagnostic report with metadata, KPIs, and fault guidance', () => {
    const md = buildDiagnosticMarkdownReport(
      {
        fileName: 'downtown-5g-drive.txt',
        sampleCount: 5000,
        sourceFormat: 'gnettrack',
        parseMode: 'worker',
        parseDurationMs: 14.2,
        generatedAtIso: '2026-12-25T22:00:00.000Z',
      },
      summary,
      analysis.faults,
    )

    expect(md).toContain('# CellScope RF Diagnostic Report')
    expect(md).toContain('`downtown-5g-drive.txt`')
    expect(md).toContain('5,000')
    expect(md).toContain('Web Worker (14 ms)')
    expect(md).toContain('## KPI Summary')
    expect(md).toContain('RSRP (Avg / Min)')
    expect(md).toContain(`${summary.meanRsrpDbm.toFixed(1)} dBm`)
    expect(md).toContain(`${summary.minRsrpDbm.toFixed(1)} dBm`)
    expect(md).toContain('SINR (Avg / Min)')
    expect(md).toContain('Avg DL Throughput')
    expect(md).toContain('Handover Count')
    expect(md).toContain('## Detected RF Faults')

    const firstFault = analysis.faults[0]
    const firstGuidance = getFaultGuidance(firstFault)
    expect(md).toContain(firstFault.label)
    expect(md).toContain(`PCI-${firstFault.servingPci}`)
    expect(md).toContain(
      `${firstFault.lat.toFixed(5)}, ${firstFault.lon.toFixed(5)}`,
    )
    expect(md).toContain(`**User Impact:** ${firstGuidance.userImpact}`)
    expect(md).toContain(
      `**Recommended Action:** ${firstGuidance.recommendedAction}`,
    )
  })

  it('handles zero-fault logs cleanly in Markdown report', () => {
    const md = buildDiagnosticMarkdownReport(
      {
        fileName: 'clean-route.csv',
        sampleCount: 120,
        parseMode: 'sync',
        parseDurationMs: 0.6,
      },
      summary,
      [] as RfFaultEvent[],
    )

    expect(md).toContain('Synchronous Fallback (0.6 ms)')
    expect(md).toContain('No RF faults exceeded the automated detection thresholds')
  })

  it('formats structured JSON report embedding User Impact and Recommended Action per fault', () => {
    const json = buildDiagnosticJsonReport(
      {
        fileName: 'expressway-trace.tsv',
        sampleCount: sampleTrace.log.samples.length,
        sourceFormat: 'gnettrack',
        parseMode: 'worker',
        parseDurationMs: 11,
        generatedAtIso: '2026-12-25T22:00:00.000Z',
      },
      summary,
      analysis.faults,
    )

    const parsed = JSON.parse(json) as DiagnosticJsonReportPayload
    expect(parsed.schema).toBe('cellscope-diagnostic-report-v1')
    expect(parsed.generatedAt).toBe('2026-12-25T22:00:00.000Z')
    expect(parsed.logMeta).toEqual({
      fileName: 'expressway-trace.tsv',
      sampleCount: sampleTrace.log.samples.length,
      sourceFormat: 'gnettrack',
      parseMode: 'worker',
      parseDurationMs: 11,
    })
    expect(parsed.summary.meanRsrpDbm).toBe(summary.meanRsrpDbm)
    expect(parsed.summary.minRsrpDbm).toBe(summary.minRsrpDbm)
    expect(parsed.faults).toHaveLength(analysis.faults.length)

    for (const fault of parsed.faults) {
      const expected = getFaultGuidance(fault.type)
      expect(fault.userImpact).toBe(expected.userImpact)
      expect(fault.recommendedAction).toBe(expected.recommendedAction)
    }
  })

  it('builds deterministic date-stamped export filenames', () => {
    const fixedDate = new Date('2026-12-25T22:00:00.000Z')
    expect(buildReportFilename('md', fixedDate)).toBe(
      'cellscope-report-2026-12-25.md',
    )
    expect(buildReportFilename('json', fixedDate)).toBe(
      'cellscope-report-2026-12-25.json',
    )
  })
})
