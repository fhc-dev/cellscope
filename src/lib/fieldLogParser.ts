export interface NeighborMeasurement {
  cellId: string | null
  pci: number | null
  rsrpDbm: number
}

export interface FieldSample {
  index: number
  timestampIso: string
  timeS: number
  lat: number
  lon: number
  speedKmh: number | null
  networkTech: string
  cellId: string | null
  pci: number
  arfcn: number | null
  rsrpDbm: number
  rsrqDb: number | null
  sinrDb: number | null
  dlMbps: number | null
  ulMbps: number | null
  neighbors: NeighborMeasurement[]
}

export type FieldLogFormat = 'gnettrack' | 'generic-rf-csv'

export interface FieldLogSummary {
  sampleCount: number
  skippedRows: number
  durationS: number
  uniquePcis: number[]
  techModes: string[]
  hasNeighbors: boolean
  hasSinr: boolean
  hasThroughput: boolean
}

export interface FieldDriveLog {
  name: string
  sourceFormat: FieldLogFormat
  delimiter: '\t' | ','
  samples: FieldSample[]
  summary: FieldLogSummary
  warnings: string[]
}

function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
}

function detectDelimiter(headerLine: string): '\t' | ',' {
  let tabs = 0
  let commas = 0
  let inQuotes = false
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i]
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (!inQuotes) {
      if (ch === '\t') tabs += 1
      else if (ch === ',') commas += 1
    }
  }
  return tabs >= 3 && tabs >= commas ? '\t' : ','
}

function splitDelimitedLine(line: string, delimiter: '\t' | ','): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  result.push(current.trim())
  return result
}

function findColumn(
  headers: readonly string[],
  aliases: readonly string[],
): number {
  for (const alias of aliases) {
    const idx = headers.indexOf(alias)
    if (idx !== -1) return idx
  }
  return -1
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null
  const trimmed = raw.trim()
  if (
    trimmed === '' ||
    trimmed === '-' ||
    trimmed === 'N/A' ||
    trimmed === 'null' ||
    trimmed === 'NaN'
  ) {
    return null
  }
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

function parseTimestampMs(raw: string | undefined): {
  ms: number | null
  iso: string | null
  numericSeconds: number | null
} {
  if (!raw || raw.trim() === '' || raw.trim() === '-') {
    return { ms: null, iso: null, numericSeconds: null }
  }
  const trimmed = raw.trim()

  // Pure numeric elapsed seconds (e.g., "0", "1.5", "124.2")
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const sec = Number(trimmed)
    if (Number.isFinite(sec)) {
      return { ms: null, iso: null, numericSeconds: sec }
    }
  }

  // G-NetTrack timestamp: YYYY.MM.DD_HH.MM.SS(.mmm)
  const gnetMatch = trimmed.match(
    /^(\d{4})\.(\d{2})\.(\d{2})[_\s](\d{2})\.(\d{2})\.(\d{2})(?:\.(\d{1,3}))?$/,
  )
  if (gnetMatch) {
    const [, y, mo, d, h, mi, s, msPart] = gnetMatch
    const msStr = (msPart ?? '000').padEnd(3, '0')
    const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}.${msStr}Z`
    const parsed = Date.parse(iso)
    if (Number.isFinite(parsed)) {
      return { ms: parsed, iso, numericSeconds: null }
    }
  }

  // Time-only HH:MM:SS(.mmm)
  const hmsMatch = trimmed.match(/^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/)
  if (hmsMatch) {
    const [, h, mi, s, msPart] = hmsMatch
    const sec =
      Number(h) * 3600 +
      Number(mi) * 60 +
      Number(s) +
      Number((msPart ?? '0').padEnd(3, '0')) / 1000
    return { ms: null, iso: trimmed, numericSeconds: sec }
  }

  // Standard ISO-8601 or YYYY-MM-DD HH:MM:SS
  const normalizedIso = trimmed.includes('T')
    ? trimmed
    : trimmed.replace(' ', 'T')
  const parsed = Date.parse(normalizedIso)
  if (Number.isFinite(parsed)) {
    return {
      ms: parsed,
      iso: new Date(parsed).toISOString(),
      numericSeconds: null,
    }
  }

  return { ms: null, iso: null, numericSeconds: null }
}

function isValidRsrp(val: number | null): val is number {
  return val !== null && val >= -160 && val <= -20
}

function parseCellNumericId(raw: string | undefined): number | null {
  const num = parseOptionalNumber(raw)
  if (num !== null && num >= 0) return Math.round(num)
  if (!raw) return null
  const digits = raw.match(/\d+/)
  if (!digits) return null
  const extracted = Number(digits[0])
  return Number.isFinite(extracted) ? extracted : null
}

/**
 * Parses a G-NetTrack TSV/CSV log or a generic RF drive-test CSV into a normalized FieldDriveLog.
 */
export function parseFieldDriveLog(
  rawText: string,
  name = 'Uploaded Drive Log',
): FieldDriveLog {
  const warnings: string[] = []
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)

  if (lines.length < 2) {
    return {
      name,
      sourceFormat: 'generic-rf-csv',
      delimiter: ',',
      samples: [],
      summary: {
        sampleCount: 0,
        skippedRows: 0,
        durationS: 0,
        uniquePcis: [],
        techModes: [],
        hasNeighbors: false,
        hasSinr: false,
        hasThroughput: false,
      },
      warnings: [
        'Log file must include a header row and at least one measurement sample.',
      ],
    }
  }

  const delimiter = detectDelimiter(lines[0])
  const headers = splitDelimitedLine(lines[0], delimiter).map(normalizeHeader)

  const isGNetTrack =
    headers.includes('level') &&
    (headers.includes('networktech') ||
      headers.includes('dl_bitrate') ||
      headers.includes('ncell1') ||
      headers.includes('nrxlev1') ||
      headers.includes('qual') ||
      headers.includes('snr'))

  const sourceFormat: FieldLogFormat = isGNetTrack
    ? 'gnettrack'
    : 'generic-rf-csv'

  const colLat = findColumn(headers, ['latitude', 'lat', 'gps_lat', 'ue_lat'])
  const colLon = findColumn(headers, [
    'longitude',
    'lon',
    'lng',
    'long',
    'gps_lon',
    'ue_lon',
  ])
  const colRsrp = findColumn(headers, [
    'rsrp',
    'rsrp_dbm',
    'serving_rsrp',
    'serving_rsrp_dbm',
    'level',
    'rxlev',
    'ss_rsrp',
    'signal',
  ])
  const colSinr = findColumn(headers, [
    'sinr',
    'sinr_db',
    'snr',
    'rs_sinr',
    'ss_sinr',
  ])
  const colRsrq = findColumn(headers, ['rsrq', 'rsrq_db', 'qual', 'ss_rsrq'])
  const colPci = findColumn(headers, [
    'pci',
    'serving_pci',
    'phys_cell_id',
    'psc',
  ])
  const colCellId = findColumn(headers, ['cellid', 'cell_id', 'eci', 'nci', 'cgi'])
  const colArfcn = findColumn(headers, [
    'arfcn',
    'earfcn',
    'nrarfcn',
    'nr_arfcn',
    'channel',
  ])
  const colSpeed = findColumn(headers, ['speed', 'speed_kmh', 'speed_kph'])
  const colTech = findColumn(headers, [
    'networktech',
    'networkmode',
    'tech',
    'rat',
    'technology',
  ])
  const colTimestamp = findColumn(headers, [
    'timestamp',
    'time',
    'time_s',
    'datetime',
    'utc_time',
  ])

  const colDlBitrateKbps = findColumn(headers, ['dl_bitrate', 'dl_kbps'])
  const colUlBitrateKbps = findColumn(headers, ['ul_bitrate', 'ul_kbps'])
  const colDlMbps = findColumn(headers, [
    'dl_mbps',
    'throughput',
    'throughput_mbps',
    'dl_throughput',
    'dl_tput',
  ])
  const colUlMbps = findColumn(headers, ['ul_mbps', 'ul_throughput', 'ul_tput'])

  // Neighbor column slots (G-NetTrack NCell1..6 / NRxLev1..6 / NPCI1..6 + generic Neighbor aliases)
  const neighborCols: {
    cellIdx: number
    pciIdx: number
    rsrpIdx: number
  }[] = []
  for (let n = 1; n <= 6; n++) {
    const cellIdx = findColumn(headers, [`ncell${n}`, `ncellid${n}`])
    const pciIdx = findColumn(headers, [`npci${n}`, `npsc${n}`, `neigh_pci_${n}`])
    const rsrpIdx = findColumn(headers, [
      `nrxlev${n}`,
      `nrsrp${n}`,
      `nlevel${n}`,
      `neigh_rsrp_${n}`,
    ])
    if (rsrpIdx !== -1) {
      neighborCols.push({ cellIdx, pciIdx, rsrpIdx })
    }
  }
  if (neighborCols.length === 0) {
    const singleNPci = findColumn(headers, ['neighbor_pci', 'neigh_pci'])
    const singleNRsrp = findColumn(headers, [
      'neighbor_rsrp_dbm',
      'neighbor_rsrp',
      'neigh_rsrp',
    ])
    if (singleNRsrp !== -1) {
      neighborCols.push({
        cellIdx: -1,
        pciIdx: singleNPci,
        rsrpIdx: singleNRsrp,
      })
    }
  }

  if (colLat === -1 || colLon === -1) {
    warnings.push(
      'Missing required GPS coordinate columns (Latitude / Longitude).',
    )
    return {
      name,
      sourceFormat,
      delimiter,
      samples: [],
      summary: {
        sampleCount: 0,
        skippedRows: lines.length - 1,
        durationS: 0,
        uniquePcis: [],
        techModes: [],
        hasNeighbors: false,
        hasSinr: false,
        hasThroughput: false,
      },
      warnings,
    }
  }

  if (colRsrp === -1) {
    warnings.push(
      'Missing required signal strength column (RSRP / Level / RxLev).',
    )
    return {
      name,
      sourceFormat,
      delimiter,
      samples: [],
      summary: {
        sampleCount: 0,
        skippedRows: lines.length - 1,
        durationS: 0,
        uniquePcis: [],
        techModes: [],
        hasNeighbors: false,
        hasSinr: false,
        hasThroughput: false,
      },
      warnings,
    }
  }

  if (colPci === -1 && colCellId === -1) {
    warnings.push(
      'No PCI or CellID column found; defaulting serving PCI to 0 for all samples.',
    )
  }

  const samples: FieldSample[] = []
  let skippedRows = 0
  let baseTimestampMs: number | null = null
  let baseNumericSec: number | null = null
  let hadMissingTimestamps = false

  const pciSet = new Set<number>()
  const techSet = new Set<string>()
  let hasNeighbors = false
  let hasSinr = false
  let hasThroughput = false

  for (let rowIdx = 1; rowIdx < lines.length; rowIdx++) {
    const cols = splitDelimitedLine(lines[rowIdx], delimiter)
    const lat = parseOptionalNumber(cols[colLat])
    const lon = parseOptionalNumber(cols[colLon])
    const rsrpDbm = parseOptionalNumber(cols[colRsrp])

    if (
      lat === null ||
      lon === null ||
      !isValidRsrp(rsrpDbm) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180 ||
      (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)
    ) {
      skippedRows += 1
      continue
    }

    const sampleIndex = samples.length
    const tsRaw = colTimestamp !== -1 ? cols[colTimestamp] : undefined
    const tsParsed = parseTimestampMs(tsRaw)

    let timeS = sampleIndex
    let timestampIso = tsParsed.iso ?? `T+${sampleIndex}s`

    if (tsParsed.ms !== null) {
      if (baseTimestampMs === null) baseTimestampMs = tsParsed.ms
      timeS = Math.max(0, (tsParsed.ms - baseTimestampMs) / 1000)
    } else if (tsParsed.numericSeconds !== null) {
      if (baseNumericSec === null) baseNumericSec = tsParsed.numericSeconds
      timeS = Math.max(0, tsParsed.numericSeconds - baseNumericSec)
      if (!tsParsed.iso) {
        timestampIso = `T+${timeS.toFixed(1)}s`
      }
    } else {
      hadMissingTimestamps = true
    }

    const cellIdRaw =
      colCellId !== -1 && cols[colCellId] && cols[colCellId] !== '-'
        ? cols[colCellId]
        : null
    const pciFromCol =
      colPci !== -1 ? parseCellNumericId(cols[colPci]) : null
    const pciFromCellId =
      pciFromCol === null && cellIdRaw !== null
        ? parseCellNumericId(cellIdRaw)
        : null
    const pci = pciFromCol ?? pciFromCellId ?? 0

    const sinrDb = colSinr !== -1 ? parseOptionalNumber(cols[colSinr]) : null
    const rsrqDb = colRsrq !== -1 ? parseOptionalNumber(cols[colRsrq]) : null
    const arfcn = colArfcn !== -1 ? parseOptionalNumber(cols[colArfcn]) : null
    const speedKmh =
      colSpeed !== -1 ? parseOptionalNumber(cols[colSpeed]) : null

    const techRaw =
      colTech !== -1 && cols[colTech] && cols[colTech] !== '-'
        ? cols[colTech].trim()
        : '4G/5G'

    let dlMbps: number | null = null
    if (colDlMbps !== -1) {
      const val = parseOptionalNumber(cols[colDlMbps])
      if (val !== null && val >= 0) dlMbps = Math.round(val * 100) / 100
    } else if (colDlBitrateKbps !== -1) {
      const kbps = parseOptionalNumber(cols[colDlBitrateKbps])
      if (kbps !== null && kbps >= 0) dlMbps = Math.round((kbps / 1000) * 100) / 100
    }

    let ulMbps: number | null = null
    if (colUlMbps !== -1) {
      const val = parseOptionalNumber(cols[colUlMbps])
      if (val !== null && val >= 0) ulMbps = Math.round(val * 100) / 100
    } else if (colUlBitrateKbps !== -1) {
      const kbps = parseOptionalNumber(cols[colUlBitrateKbps])
      if (kbps !== null && kbps >= 0) ulMbps = Math.round((kbps / 1000) * 100) / 100
    }

    const neighbors: NeighborMeasurement[] = []
    for (let i = 0; i < neighborCols.length; i++) {
      const nc = neighborCols[i]
      const nRsrp = parseOptionalNumber(cols[nc.rsrpIdx])
      if (!isValidRsrp(nRsrp)) continue

      const nCellId =
        nc.cellIdx !== -1 && cols[nc.cellIdx] && cols[nc.cellIdx] !== '-'
          ? cols[nc.cellIdx]
          : null
      const nPci =
        nc.pciIdx !== -1
          ? parseCellNumericId(cols[nc.pciIdx])
          : parseCellNumericId(nCellId ?? undefined)

      neighbors.push({
        cellId: nCellId,
        pci: nPci,
        rsrpDbm: nRsrp,
      })
    }
    neighbors.sort((a, b) => b.rsrpDbm - a.rsrpDbm)

    if (neighbors.length > 0) hasNeighbors = true
    if (sinrDb !== null) hasSinr = true
    if (dlMbps !== null) hasThroughput = true
    pciSet.add(pci)
    techSet.add(techRaw)

    samples.push({
      index: sampleIndex,
      timestampIso,
      timeS: Math.round(timeS * 1000) / 1000,
      lat,
      lon,
      speedKmh,
      networkTech: techRaw,
      cellId: cellIdRaw,
      pci,
      arfcn: arfcn !== null ? Math.round(arfcn) : null,
      rsrpDbm: Math.round(rsrpDbm * 10) / 10,
      rsrqDb: rsrqDb !== null ? Math.round(rsrqDb * 10) / 10 : null,
      sinrDb: sinrDb !== null ? Math.round(sinrDb * 10) / 10 : null,
      dlMbps,
      ulMbps,
      neighbors,
    })
  }

  if (skippedRows > 0) {
    warnings.push(
      `Skipped ${skippedRows} malformed or incomplete row${skippedRows === 1 ? '' : 's'}.`,
    )
  }
  if (hadMissingTimestamps && samples.length > 0) {
    warnings.push(
      'Missing or non-standard timestamps on some rows; assumed 1 Hz sample spacing.',
    )
  }

  const durationS =
    samples.length > 1
      ? Math.max(0, samples[samples.length - 1].timeS - samples[0].timeS)
      : 0

  return {
    name,
    sourceFormat,
    delimiter,
    samples,
    summary: {
      sampleCount: samples.length,
      skippedRows,
      durationS: Math.round(durationS * 10) / 10,
      uniquePcis: Array.from(pciSet).sort((a, b) => a - b),
      techModes: Array.from(techSet),
      hasNeighbors,
      hasSinr,
      hasThroughput,
    },
    warnings,
  }
}

function formatGNetTrackTimestamp(iso: string, fallbackIdx: number): string {
  const ms = Date.parse(iso)
  const d = Number.isFinite(ms)
    ? new Date(ms)
    : new Date(Date.UTC(2026, 4, 15, 16, 0, fallbackIdx))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}_${pad(d.getUTCHours())}.${pad(d.getUTCMinutes())}.${pad(d.getUTCSeconds())}`
}

/**
 * Serializes a FieldDriveLog into authentic G-NetTrack TSV format so users can
 * download, inspect, or re-import a real G-NetTrack schema file.
 */
export function exportFieldLogToGNetTrackTsv(log: FieldDriveLog): string {
  const header = [
    'Timestamp',
    'Longitude',
    'Latitude',
    'Speed',
    'NetworkTech',
    'CellID',
    'PCI',
    'ARFCN',
    'Level',
    'Qual',
    'SNR',
    'DL_bitrate',
    'UL_bitrate',
    'NCell1',
    'NPCI1',
    'NRxLev1',
    'NCell2',
    'NPCI2',
    'NRxLev2',
    'NCell3',
    'NPCI3',
    'NRxLev3',
    'NCell4',
    'NPCI4',
    'NRxLev4',
    'NCell5',
    'NPCI5',
    'NRxLev5',
    'NCell6',
    'NPCI6',
    'NRxLev6',
  ]

  const lines = [header.join('\t')]

  for (let i = 0; i < log.samples.length; i++) {
    const s = log.samples[i]
    const cols: string[] = [
      formatGNetTrackTimestamp(s.timestampIso, i),
      s.lon.toFixed(6),
      s.lat.toFixed(6),
      s.speedKmh !== null ? s.speedKmh.toFixed(1) : '0.0',
      s.networkTech,
      s.cellId ?? String(100000 + s.pci),
      String(s.pci),
      s.arfcn !== null ? String(s.arfcn) : '632000',
      s.rsrpDbm.toFixed(1),
      s.rsrqDb !== null ? s.rsrqDb.toFixed(1) : '-10.0',
      s.sinrDb !== null ? s.sinrDb.toFixed(1) : '-',
      s.dlMbps !== null ? String(Math.round(s.dlMbps * 1000)) : '0',
      s.ulMbps !== null ? String(Math.round(s.ulMbps * 1000)) : '0',
    ]

    for (let n = 0; n < 6; n++) {
      const nb = s.neighbors[n]
      if (nb) {
        cols.push(
          nb.cellId ?? (nb.pci !== null ? String(100000 + nb.pci) : '-'),
          nb.pci !== null ? String(nb.pci) : '-',
          nb.rsrpDbm.toFixed(1),
        )
      } else {
        cols.push('-', '-', '-')
      }
    }

    lines.push(cols.join('\t'))
  }

  return lines.join('\n')
}
