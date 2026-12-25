# CellScope

Interactive 2D RF coverage, 5G/LTE signal attenuation, and 3GPP Event A3 handover simulator & drive-test telemetry viewer. Runs 100% client-side with zero backend dependencies.

## Features

- **Multi-Band RF Propagation Engine** (`src/lib/rfEngine.ts`): Log-distance path loss + exact 2D ray-obstacle intersection attenuation for **LTE 700 MHz**, **5G Sub-6 3.5 GHz**, and **5G mmWave 28 GHz**, with co-channel interference + thermal noise SINR.
- **3GPP Event A3 Handover & RLF State Machine**: Deterministic Time-to-Trigger (`TTT`), A3 Offset + Hysteresis evaluation, Ping-Pong detection (return within 3 s), T310 Radio Link Failure (`RLF_CALL_DROP`), and RRC `RECOVERY`.
- **Three Built-in Drive-Test Scenarios** (`src/lib/scenarios.ts`):
  1. **Urban mmWave Shadowing** — 28 GHz gNB + Sub-6 fallback across concrete buildings.
  2. **Highway Ping-Pong Handover** — Overlapping Sub-6 sectors demonstrating A3 instability and live Hysteresis/TTT mitigation.
  3. **Marginal Coverage RLF** — Sub-6 cell-edge drop below `-110 dBm` with T310 RLF and LTE 700 MHz macro recovery.
- **Interactive 2D Field Canvas** (`src/components/RfCanvas.tsx`): 60 fps offscreen-rendered `RSRP`, `SINR`, and `Serving Cell` heatmaps, draggable towers/obstacles/UE, live beam lines, coordinate grid, and meter scale bar.
- **Oscilloscope & CSV Telemetry** (`src/components/TelemetryStrip.tsx`, `src/lib/csvTelemetry.ts`): Real-time RSRP time-series chart with event markers, interactive event log, and CSV export/import replay.

## Development

```bash
npm install
npm run dev
npm test
npm run build
```
