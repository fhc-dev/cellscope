# CellScope

Interactive 2D RF coverage, 5G/LTE signal attenuation, directional sector antenna modeling, and 3GPP Event A3 handover simulator & drive-test telemetry viewer. Runs 100% client-side with zero backend dependencies.

## Features

- **Multi-Band RF Propagation & Directional Sector Engine** ([`src/lib/rfEngine.ts`](src/lib/rfEngine.ts)):
  - Log-distance path loss + exact 2D ray-obstacle intersection attenuation for **LTE 700 MHz** (10 MHz), **5G Sub-6 3.5 GHz** (100 MHz), and **5G mmWave 28 GHz** (400 MHz).
  - 3GPP TR 38.901 horizontal directional sector antenna pattern (`omni` vs `sector`, configurable azimuth, 3 dB beamwidth, and 22 dB front-to-back ratio).
  - Co-channel interference + thermal noise SINR and attenuated Shannon capacity DL Throughput (`Mbps`) estimation.
- **3GPP Event A3 Handover & RLF State Machine**: Deterministic Time-to-Trigger (`TTT`), A3 Offset + Hysteresis evaluation, Ping-Pong detection (return within 3 s), T310 Radio Link Failure (`RLF_CALL_DROP`), and RRC `RECOVERY`.
- **Deterministic Full-Route KPI & A/B Comparison Engine** ([`src/lib/kpiEngine.ts`](src/lib/kpiEngine.ts)): Live calculation of Connected %, Mean RSRP, Mean SINR, Mean DL Throughput, Handovers, Ping-Pong %, and RLF drops with one-click **Pin Baseline** vs **Current** color-coded deltas.
- **3GPP TS 38.331 L3 RRC Signaling Trace & ASN.1 Decoder** ([`src/lib/rrcSignaling.ts`](src/lib/rrcSignaling.ts)): QXDM/XCAP-style Layer-3 message table (`MeasurementReport`, `RRCReconfiguration`, `RRCReconfigurationComplete`, `RadioLinkFailure_Indication`, `RRCReestablishment*`), 3-column `UE ↔ Source gNB ↔ Target gNB` sequence ladder, decoded ASN.1 IE tree, and JSON export.
- **Three Built-in Drive-Test Scenarios** ([`src/lib/scenarios.ts`](src/lib/scenarios.ts)):
  1. **Urban mmWave Shadowing** — Directional 28 GHz gNB (65° beam) + Sub-6 sector fallback across concrete buildings.
  2. **Highway Ping-Pong Handover** — Overlapping Sub-6 highway sectors demonstrating A3 instability and live Hysteresis/TTT mitigation.
  3. **Marginal Coverage RLF** — Sub-6 cell-edge drop below `-110 dBm` with T310 RLF and LTE 700 MHz macro recovery.
- **Interactive 2D Field Canvas & Oscilloscope** ([`src/components/RfCanvas.tsx`](src/components/RfCanvas.tsx), [`src/components/TelemetryStrip.tsx`](src/components/TelemetryStrip.tsx)): High-resolution offscreen-rendered `RSRP`, `SINR`, and `Serving Cell` heatmaps, sector boresight arrows & 3 dB beam arcs, draggable towers/obstacles/UE, real-time RSRP oscilloscope, and CSV export/import replay.

## Development

```bash
npm install
npm run dev
npm test
npm run build
```
