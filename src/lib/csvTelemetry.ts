import {
  estimateThroughputMbps,
  type LinkState,
  type TelemetryEvent,
  type TelemetryEventType,
  type TelemetrySample,
} from './rfEngine'

export const CSV_HEADER =
  'time_s,ue_x,ue_y,serving_pci,serving_rsrp_dbm,neighbor_pci,neighbor_rsrp_dbm,sinr_db,throughput_mbps,event'

const VALID_EVENTS = new Set<TelemetryEventType>([
  'HANDOVER',
  'PING_PONG',
  'RLF_CALL_DROP',
  'RECOVERY',
])

function formatOptionalNumber(value: number | null, decimals = 2): string {
  if (value === null || !Number.isFinite(value)) return ''
  return value.toFixed(decimals)
}

function formatOptionalInt(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  return String(Math.round(value))
}

/**
 * Serializes drive-test telemetry samples into CellScope's canonical CSV format.
 */
export function exportTelemetryCsv(samples: readonly TelemetrySample[]): string {
  const lines = [CSV_HEADER]
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    lines.push(
      [
        s.timeS.toFixed(3),
        s.ueX.toFixed(2),
        s.ueY.toFixed(2),
        formatOptionalInt(s.servingPci),
        s.servingRsrpDbm.toFixed(2),
        formatOptionalInt(s.neighborPci),
        formatOptionalNumber(s.neighborRsrpDbm, 2),
        s.sinrDb.toFixed(2),
        s.throughputMbps.toFixed(1),
        s.event ?? '',
      ].join(','),
    )
  }
  return lines.join('\n')
}

export interface ParsedCsvTelemetry {
  samples: TelemetrySample[]
  events: TelemetryEvent[]
  errors: string[]
}

/**
 * Parses a CellScope telemetry CSV file for replay on the oscilloscope strip and 2D canvas.
 * Backward compatible with v1 CSV files that omit the optional throughput_mbps column.
 */
export function parseTelemetryCsv(csvText: string): ParsedCsvTelemetry {
  const errors: string[] = []
  const samples: TelemetrySample[] = []
  const events: TelemetryEvent[] = []

  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (rawLines.length < 2) {
    return {
      samples: [],
      events: [],
      errors: [
        'CSV file must contain a header row and at least one telemetry sample.',
      ],
    }
  }

  const headerCols = rawLines[0].split(',').map((h) => h.trim().toLowerCase())
  const requiredCols = [
    'time_s',
    'ue_x',
    'ue_y',
    'serving_pci',
    'serving_rsrp_dbm',
    'neighbor_pci',
    'neighbor_rsrp_dbm',
    'sinr_db',
    'event',
  ]

  const colIndex: Record<string, number> = {}
  for (const col of requiredCols) {
    const idx = headerCols.indexOf(col)
    if (idx === -1) {
      errors.push(`Missing required CSV column: "${col}"`)
    } else {
      colIndex[col] = idx
    }
  }

  // Optional v2 column
  const throughputColIdx = headerCols.indexOf('throughput_mbps')

  if (errors.length > 0) {
    return { samples: [], events: [], errors }
  }

  let currentLinkState: LinkState = 'CONNECTED'
  let prevServingPci: number | null = null

  for (let row = 1; row < rawLines.length; row++) {
    const cols = rawLines[row].split(',').map((c) => c.trim())
    const timeS = Number(cols[colIndex.time_s])
    const ueX = Number(cols[colIndex.ue_x])
    const ueY = Number(cols[colIndex.ue_y])
    const servingPciRaw = cols[colIndex.serving_pci]
    const servingPci = servingPciRaw === '' ? null : Number(servingPciRaw)
    const servingRsrpDbm = Number(cols[colIndex.serving_rsrp_dbm])
    const neighborPciRaw = cols[colIndex.neighbor_pci]
    const neighborPci = neighborPciRaw === '' ? null : Number(neighborPciRaw)
    const neighborRsrpRaw = cols[colIndex.neighbor_rsrp_dbm]
    const neighborRsrpDbm =
      neighborRsrpRaw === '' ? null : Number(neighborRsrpRaw)
    const sinrDb = Number(cols[colIndex.sinr_db])
    const rawEvent = (cols[colIndex.event] ?? '').toUpperCase()

    if (
      !Number.isFinite(timeS) ||
      !Number.isFinite(ueX) ||
      !Number.isFinite(ueY) ||
      !Number.isFinite(servingRsrpDbm) ||
      !Number.isFinite(sinrDb)
    ) {
      errors.push(`Row ${row + 1}: invalid numeric telemetry value.`)
      continue
    }

    const eventType: TelemetryEventType | null = VALID_EVENTS.has(
      rawEvent as TelemetryEventType,
    )
      ? (rawEvent as TelemetryEventType)
      : null

    if (eventType === 'RLF_CALL_DROP') {
      currentLinkState = 'RLF_DROP'
    } else if (
      eventType === 'RECOVERY' ||
      eventType === 'HANDOVER' ||
      eventType === 'PING_PONG'
    ) {
      currentLinkState = 'CONNECTED'
    }

    const throughputRaw =
      throughputColIdx >= 0 ? cols[throughputColIdx] : undefined
    const parsedThroughput =
      throughputRaw !== undefined && throughputRaw !== ''
        ? Number(throughputRaw)
        : NaN
    const throughputMbps = Number.isFinite(parsedThroughput)
      ? parsedThroughput
      : estimateThroughputMbps(sinrDb, 'NR_SUB6_3500', currentLinkState)

    samples.push({
      timeS,
      ueX,
      ueY,
      servingPci:
        servingPci !== null && Number.isFinite(servingPci) ? servingPci : null,
      servingBand: null,
      servingRsrpDbm,
      neighborPci:
        neighborPci !== null && Number.isFinite(neighborPci)
          ? neighborPci
          : null,
      neighborRsrpDbm:
        neighborRsrpDbm !== null && Number.isFinite(neighborRsrpDbm)
          ? neighborRsrpDbm
          : null,
      sinrDb,
      throughputMbps,
      linkState: currentLinkState,
      event: eventType,
    })

    if (eventType) {
      const fromPci =
        eventType === 'RLF_CALL_DROP' ? servingPci : prevServingPci
      const toPci = eventType === 'RLF_CALL_DROP' ? null : servingPci
      events.push({
        id: `csv-evt-${row}-${Math.round(timeS * 1000)}`,
        timeMs: timeS * 1000,
        type: eventType,
        fromPci,
        toPci,
        servingRsrpDbm,
        neighborRsrpDbm,
        sinrDb,
        message: formatImportedEventMessage(
          eventType,
          fromPci,
          toPci,
          servingRsrpDbm,
        ),
      })
    }

    prevServingPci = servingPci
  }

  return { samples, events, errors }
}

function formatImportedEventMessage(
  type: TelemetryEventType,
  fromPci: number | null,
  toPci: number | null,
  rsrpDbm: number,
): string {
  switch (type) {
    case 'HANDOVER':
      return `CSV HO PCI-${fromPci ?? '?'} → PCI-${toPci ?? '?'} (${rsrpDbm.toFixed(1)} dBm)`
    case 'PING_PONG':
      return `CSV Ping-Pong PCI-${fromPci ?? '?'} → PCI-${toPci ?? '?'} (${rsrpDbm.toFixed(1)} dBm)`
    case 'RLF_CALL_DROP':
      return `CSV RLF Drop on PCI-${fromPci ?? '?'} (${rsrpDbm.toFixed(1)} dBm)`
    case 'RECOVERY':
      return `CSV Recovery on PCI-${toPci ?? '?'} (${rsrpDbm.toFixed(1)} dBm)`
  }
}

export function triggerCsvDownload(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
