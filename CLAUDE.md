# CellScope Engineering & Anti-Slop Frontend Standard

All UI work in this repository MUST adhere to the standing Anti-Slop Frontend Standard below, preserving CellScope's Tektronix / Braun precision hardware instrument aesthetic (`#0b0d10` matte dark chassis, `#12161b` elevated panels, crisp `1px` hairline borders, signal colors reserved strictly for RF/telemetry states).

## Standing Anti-Slop Frontend Standard

1. **One Metadata Line Per Item**
   - Keep list rows, fault cards, and event entries scannable with a single compact metadata line per item (e.g., PCI + coordinates). Do not stack multiple redundant sub-lines or tag clouds.

2. **Verified Metrics Only**
   - Every number displayed in the UI or reports must come directly from measured input logs, deterministic physics/diagnostics computations, or explicitly labeled `SIMULATED` projections. Never fabricate placeholder KPIs or unverified telemetry.

3. **WCAG AA Contrast (`>= 4.5:1`) Everywhere**
   - All readable text—including small `9–11px` labels, hints, badges, severity tags, and map pins—must meet WCAG AA contrast (`>= 4.5:1`) against its rendered background (including alpha-tinted fills).
   - Use dark ink (`#0b0d10`) on amber/bright pins (`#f59e0b`) and high-contrast red text (`#f87171`) on dark red-tinted badges (`>= 6.0:1`).

4. **No Redundant Decorative Eyebrows or Chips**
   - Omit marketing hero copy, decorative eyebrow badges, filler subtitles, and non-functional pills. Every visual indicator must convey live telemetry, filter state, or an interactive action.

5. **Strict Typography Discipline (Max 2 Font Families & 6 Font Sizes)**
   - Use at most **2 font families** (`Inter` sans-serif for headers/UI chrome, `JetBrains Mono` with `font-variant-numeric: tabular-nums` for all numeric telemetry, coordinates, timestamps, and dBm/dB readouts).
   - Keep the type scale disciplined across at most **6 distinct font sizes**.

6. **Complete `:focus-visible` Keyboard Coverage**
   - Every interactive control (mode tabs, filter chips, dropzone, `<select>` inputs, range sliders, buttons, cards, and links) MUST render a clear, high-contrast `:focus-visible` ring (`outline: 2px solid var(--sig-cyan); outline-offset: 2px;`).
   - Never strip focus indicators with `outline: none` without an explicit high-contrast `:focus-visible` replacement, and never let parent `overflow: hidden` clip focus rings.

7. **Reduced Motion Support (`prefers-reduced-motion`)**
   - Always include `@media (prefers-reduced-motion: reduce)` to halt infinite animations (e.g., worker status pulse) and eliminate non-essential transitions.

8. **Clean Motion & Hover Semantics**
   - Never use `transition: all`; always transition explicit properties (`background-color`, `border-color`, `color`).
   - Never add hover lifts (`translateY`) or pointer cursors to non-interactive containers.

9. **Zero AI-Slop Visual Clutter**
   - Strictly NO purple/blue SaaS gradients, NO decorative glow orbs, and NO glassmorphism blur cards.

10. **Horizontal Scroll Overflow Cues**
    - Any horizontally scrollable toolbar or strip must provide clear visual overflow cues so clipped controls remain discoverable.

11. **Verification Bar (`1440px` & `390px`)**
    - Zero console errors, zero uncaught page errors, and zero horizontal overflow at both desktop (`1440px`) and mobile (`390px`) viewports.
    - Before pushing, always verify `npm test`, `npm run lint`, and `npm run build` pass with zero errors and preserve code-splitting (`SimulatorWorkspace` and `rfLogWorker` chunks).
