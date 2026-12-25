# CellScope

[![CI](https://github.com/fhc-dev/cellscope/actions/workflows/ci.yml/badge.svg)](https://github.com/fhc-dev/cellscope/actions/workflows/ci.yml)

**Field Drive-Test Log Analyzer, Automated RF Fault Diagnostics & 3GPP 5G/LTE Handover Instrument**

Live Demo: **[fhc-dev.github.io/cellscope](https://fhc-dev.github.io/cellscope/)**

![CellScope v4 Field Drive-Test Analyzer](docs/cellscope-v4-desktop.png)

## What It Does
CellScope is a 100% client-side RF engineering workbench built with Vite, React, TypeScript, and Leaflet. It combines a **Field Drive-Test Log Analyzer** for real GPS/RF logs with an interactive **2D RF Propagation & 3GPP Event A3/RRC Simulator**.

### 1. Field Drive-Test Log Analyzer (Default Mode)
- **Real Field Log Ingestion (`G-NetTrack` TSV/CSV & Generic RF CSV)**: Drag-and-drop real Android `G-NetTrack` drive-test logs or generic GPS/RF CSVs (`100%` local in-browser parsing) alongside two built-in realistic 1 Hz urban/expressway sample traces.
- **Automated 4-Class RF Fault Diagnostics**: Scans measured RSRP, RSRQ, SINR, and neighbor-cell columns to automatically detect and localize:
  - **Coverage Hole** (Serving RSRP `< -110 dBm` with no viable neighbor `> -105 dBm`)
  - **Pilot Pollution** (Strong serving RSRP `> -100 dBm` with `>= 3` overlapping cells within `5 dB` driving SINR `< 0 dB`)
  - **Ping-Pong Handover** (`A → B → A` serving PCI oscillation within `<= 10s`)
  - **Too-Late Handover** (Serving RSRP/SINR collapse while a stronger neighbor was already available)
- **Synchronized Street Map & Telemetry Scrubbing**: Interactive CartoDB Positron Leaflet map color-coded by `RSRP`, `SINR`, `DL Mbps`, or `Serving PCI`, bidirectionally synced with an RSRP/SINR time-series oscilloscope, serving + neighbor cell table, root-cause recommendations, and JSON diagnostic report export.

### 2. RF Simulator Mode (v1–v3)
- **2D Ray-Traced RF Heatmap & 3GPP TR 38.901 Sector Antennas**: Models path loss and obstacle attenuation across **LTE 700 MHz**, **5G Sub-6 3.5 GHz**, and **5G mmWave 28 GHz** with configurable directional sector azimuth, beamwidth, and SINR-based DL Throughput (`Mbps`).
- **3GPP Event A3 Handover, RLF & A/B KPI Compare**: Live sliders for `A3 Offset`, `Hysteresis`, `TTT`, and `RLF Threshold` with instant full-route baseline vs. current KPI delta comparison.
- **QXDM-Style 3GPP TS 38.331 L3 RRC Trace & ASN.1 Decoder**: Synchronized `MeasurementReport` → `RRCReconfiguration` → `RRCReconfigurationComplete` and `T310` RLF sequences with decoded IE inspection.

![CellScope RF Simulator View](docs/cellscope-v3-desktop.png)

## Architecture

```mermaid
flowchart LR
  LOG[G-NetTrack TSV / RF CSV] --> PARSE[fieldLogParser.ts<br/>Normalization & Alias Mapping]
  PARSE --> DIAG[rfDiagnostics.ts<br/>Coverage Hole · Pilot Pollution · Ping-Pong · Too-Late HO]
  DIAG --> MAP[FieldAnalyzer.tsx<br/>Leaflet Map · Fault Cards · Synced Oscilloscope]

  UI[RfCanvas / ControlRail / TelemetryStrip] --> RF[rfEngine.ts<br/>Path Loss · Ray Obstacles · Sector Gain · Event A3/RLF]
  RF --> KPI[kpiEngine.ts<br/>Deterministic KPI & A/B Compare]
  RF --> RRC[rrcSignaling.ts<br/>3GPP TS 38.331 L3 Trace & ASN.1 Decoder]
```

## Development & Verification

```bash
npm install
npm test        # 33 unit tests across field log parsing, RF fault diagnostics, physics, KPI, and RRC signaling
npm run lint    # oxlint
npm run dev     # local dev server
npm run build   # production static bundle (base: './')
```
