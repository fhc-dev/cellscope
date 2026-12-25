# CellScope

**Interactive 2D RF Coverage, 5G/LTE Signal Attenuation & 3GPP Event A3 Handover Simulator**

Live Demo: **[fhc-dev.github.io/cellscope](https://fhc-dev.github.io/cellscope/)**

![CellScope v3 Instrument View](docs/cellscope-v3-desktop.png)

## What It Does
CellScope is a 100% client-side RF field-instrument web app built with Vite, React, and TypeScript. It models real-world wireless propagation, directional sector antennas, 3GPP handover state transitions, and Layer-3 RRC signaling in real time inside the browser.

- **2D Ray-Traced RF Heatmap & Obstacles**: Models Free-Space / Log-Distance path loss across **LTE 700 MHz**, **5G Sub-6 3.5 GHz**, and **5G mmWave 28 GHz**, accumulating ray-segment penetration loss through glass, concrete, and heavy urban buildings.
- **3GPP TR 38.901 Directional Sector Antennas**: Switch cell towers between omnidirectional and directional sector patterns with configurable azimuth, beamwidth, and front-to-back attenuation.
- **3GPP Event A3 Handover & RLF Engine**: Live sliders for `A3 Offset`, `Hysteresis`, `Time-to-Trigger (TTT)`, and `RLF Threshold` driving deterministic `HANDOVER`, `PING_PONG`, `RLF_CALL_DROP`, and `RECOVERY` transitions, plus SINR-based DL Throughput (`Mbps`) estimation.
- **Deterministic Drive-Test KPI & A/B Baseline Comparison**: Pin any configuration as a baseline and immediately compare full-route `Connected %`, `Mean RSRP`, `Mean Throughput`, `Handovers`, `Ping-Pong %`, and `RLF` counts with color-coded deltas.
- **QXDM/XCAP-Inspired L3 RRC Trace & ASN.1 Decoder**: Generates synchronized 3GPP TS 38.331 signaling sequences (`MeasurementReport` → `RRCReconfiguration` → `RRCReconfigurationComplete`, and `T310` RLF → `RRCReestablishment*`) with a sequence ladder, decoded IE tree, and JSON/CSV export.

## Architecture

```mermaid
flowchart LR
  UI[RfCanvas / ControlRail / TelemetryStrip] --> RF[rfEngine.ts<br/>Path Loss · Ray Obstacles · Sector Gain · Event A3/RLF]
  RF --> KPI[kpiEngine.ts<br/>Deterministic Full-Route KPI & A/B Compare]
  RF --> RRC[rrcSignaling.ts<br/>3GPP TS 38.331 L3 Trace & ASN.1 Decoder]
  RF --> CSV[csvTelemetry.ts<br/>Drive-Test CSV Export & Replay]
```

## Development & Verification

```bash
npm install
npm test        # 22 unit tests across RF physics, handover, KPI, CSV, and RRC signaling
npm run dev     # local dev server
npm run build   # production static bundle (base: './')
```
