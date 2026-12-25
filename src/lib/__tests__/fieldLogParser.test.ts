import { describe, expect, it } from 'vitest'
import {
  exportFieldLogToGNetTrackTsv,
  parseFieldDriveLog,
} from '../fieldLogParser'
import { SAMPLE_FIELD_TRACES } from '../sampleFieldLogs'

describe('Real Field Log Parser (fieldLogParser.ts)', () => {
  it('parses G-NetTrack TSV schema with kbps->Mbps conversion, timestamps, and NCell1..6 neighbors', () => {
    const gnetTsv = [
      'Timestamp\tLongitude\tLatitude\tSpeed\tNetworkTech\tCellID\tPCI\tARFCN\tLevel\tQual\tSNR\tDL_bitrate\tUL_bitrate\tNCell1\tNPCI1\tNRxLev1\tNCell2\tNPCI2\tNRxLev2',
      '2026.05.15_14.20.00\t-122.3981\t37.7881\t32.4\t5G\t501101\t101\t632000\t-84.5\t-9.2\t14.8\t245600\t38200\t501102\t102\t-92.1\t501103\t103\t-89.4',
      '2026.05.15_14.20.01\t-122.3985\t37.7878\t34.0\t5G\t501101\t101\t632000\t-86.0\t-10.1\t12.2\t198000\t31000\t501102\t102\t-90.5\t-\t-\t-',
      '2026.05.15_14.20.02\t0\t0\t0\t5G\t501101\t101\t632000\t-90.0\t-10\t10\t0\t0\t-\t-\t-\t-\t-\t-',
    ].join('\n')

    const parsed = parseFieldDriveLog(gnetTsv, 'test-gnet.txt')
    expect(parsed.sourceFormat).toBe('gnettrack')
    expect(parsed.delimiter).toBe('\t')
    expect(parsed.samples).toHaveLength(2)
    expect(parsed.summary.skippedRows).toBe(1)
    expect(parsed.warnings.length).toBeGreaterThan(0)

    const s0 = parsed.samples[0]
    expect(s0.timeS).toBe(0)
    expect(s0.lat).toBeCloseTo(37.7881, 4)
    expect(s0.lon).toBeCloseTo(-122.3981, 4)
    expect(s0.pci).toBe(101)
    expect(s0.arfcn).toBe(632000)
    expect(s0.rsrpDbm).toBe(-84.5)
    expect(s0.rsrqDb).toBe(-9.2)
    expect(s0.sinrDb).toBe(14.8)
    expect(s0.dlMbps).toBeCloseTo(245.6, 1)
    expect(s0.ulMbps).toBeCloseTo(38.2, 1)
    // Neighbors sorted descending by RSRP (-89.4 before -92.1)
    expect(s0.neighbors).toHaveLength(2)
    expect(s0.neighbors[0].pci).toBe(103)
    expect(s0.neighbors[0].rsrpDbm).toBe(-89.4)
    expect(s0.neighbors[1].pci).toBe(102)

    expect(parsed.samples[1].timeS).toBe(1)
    expect(parsed.samples[1].neighbors).toHaveLength(1)
  })

  it('parses generic RF drive-test CSV with case-insensitive header aliases', () => {
    const genericCsv = [
      'Time,LAT,LNG,RxLev,SNR,Qual,CellID,Throughput',
      '0,37.7750,-122.4180,-91.2,9.5,-11.0,PCI-42,64.5',
      '2.5,37.7755,-122.4175,-95.8,4.2,-12.5,PCI-42,31.2',
      '5.0,37.7760,-122.4170,-88.0,13.0,-9.5,PCI-45,92.0',
    ].join('\n')

    const parsed = parseFieldDriveLog(genericCsv, 'generic.csv')
    expect(parsed.sourceFormat).toBe('generic-rf-csv')
    expect(parsed.delimiter).toBe(',')
    expect(parsed.samples).toHaveLength(3)
    expect(parsed.summary.durationS).toBe(5)
    expect(parsed.summary.uniquePcis).toEqual([42, 45])
    expect(parsed.samples[0].rsrpDbm).toBe(-91.2)
    expect(parsed.samples[0].sinrDb).toBe(9.5)
    expect(parsed.samples[0].dlMbps).toBe(64.5)
    expect(parsed.samples[2].pci).toBe(45)
  })

  it('round-trips built-in sample traces through G-NetTrack TSV export and parse cleanly', () => {
    const trace = SAMPLE_FIELD_TRACES[0]
    const tsv = exportFieldLogToGNetTrackTsv(trace.log)
    const reparsed = parseFieldDriveLog(tsv, 'roundtrip.tsv')

    expect(reparsed.sourceFormat).toBe('gnettrack')
    expect(reparsed.delimiter).toBe('\t')
    expect(reparsed.warnings).toEqual([])
    expect(reparsed.samples.length).toBe(trace.log.samples.length)
    expect(reparsed.samples[0].pci).toBe(trace.log.samples[0].pci)
    expect(reparsed.samples[0].rsrpDbm).toBeCloseTo(
      trace.log.samples[0].rsrpDbm,
      1,
    )
    expect(reparsed.samples[0].neighbors.length).toBe(
      trace.log.samples[0].neighbors.length,
    )
  })

  it('gracefully handles missing required columns without throwing', () => {
    const badCsv = 'Foo,Bar\n1,2\n3,4'
    const parsed = parseFieldDriveLog(badCsv, 'bad.csv')
    expect(parsed.samples).toEqual([])
    expect(parsed.warnings.length).toBeGreaterThan(0)
  })
})
