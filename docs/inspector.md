# Developer Inspector

Desktop Web Sim (the downloaded app or `npm run dev`) includes a collapsible
**Developer Inspector** drawer for the running device. Open it from the
terminal-icon button in the toolbar or with **Ctrl+Shift+I** / **Cmd+Shift+I**
on macOS. The drawer has four tabs — **Console**, **Network**, **Layout** and
**Performance** — plus a **Bounds** quick toggle, a close button and live count
badges. The hosted Browser Studio is a separate UI with its own quick controls,
Inspector drawer and mini Console/Network log; see the
[parity matrix](parity-matrix.md).

The inspector reads the same simulator state, event bus, transport log and
control list used by the [CLI and MCP](agent-reference.md). Opening state,
selected tab, safe-area overlay and vision filter persist in workspace
preferences (`web-sim.workspace.v1`), so a reload restores them for the same
origin/profile.

## Console

The **Console** tab lists recent simulator and guest events (newest first, up
to 200 rendered rows) with sequence number, local timestamp, app, event type,
detail and severity coloring.

- **Filter row:** free-text search over app, type and detail; a category
  selector for `All types`, `Input & Gestures`, `Device & Sensors`,
  `Network & Push`, and `System & Permissions`.
- **Filter chips (Wave 8):** `All`, `Errors`, `Warnings`, `Input`, `Network`,
  and `System`. Chips filter by classified severity or event category. The
  category selector and chip combine; errors/warnings use declared severity or
  error/warning text patterns and are rendered with severity classes
  (`info`, `warning`, `error`).
- **Actions:** **Copy JSON** copies the currently filtered events to the
  clipboard; **Export JSON** downloads `console-events-<timestamp>.json` with
  the filtered array; **Export .log** downloads `console-events-<timestamp>.log`
  with one timestamped line per event. **Clear** empties the console event log.

Console helpers live in [`web/dom.ts`](../web/dom.ts) (`filterConsoleEvents`,
`buildConsoleExport`, `consoleEventSeverity`, `consoleEventCategory`,
`CONSOLE_FILTER_CHIPS`). Console events are also available through
`events` and `logs --kind events`; the device event list can include sensitive
text, so only export or share logs you intend to share.

## Network

The **Network** tab shows sanitized guest HTTP/WebSocket traffic recorded by
the local transport: method, endpoint, status, time, size and active network
profile.

- **Filtering:** a free-text field matches method, origin, path or status;
  **method** filter (`ALL`, `GET`, `POST`, `PUT`, `DELETE`); **status** filter
  (`ALL`, `2xx`, `3xx`, `4xx`, `5xx`, `ERR`); and **Reset Filters**. The summary
  reports visible request and error counts. **Clear** empties the network log
  and resets filters.
- **Request detail:** select a row (click, `Enter` or `Space`) to open the
  detail drawer with method/URL, status/error, elapsed time, bytes, profile,
  a generated **cURL** command, request headers, response headers and a
  formatted **response preview**. JSON bodies are pretty-printed and
  labeled; non-JSON text is shown verbatim; empty or failed responses explain
  that no body was captured.
- **cURL export:** **Copy as cURL** copies the current request as a shell
  `curl` command including method, URL, request headers and body. Saved files
  never contain browser credentials; cross-origin redirects are handled by the
  local gateway. See [guest networking](transport.md) for gateway limits,
  offline behavior and Android TLS/OkHttp restrictions.

Network helpers and cURL formatting live in [`web/dom.ts`](../web/dom.ts)
(`filterNetworkEntries`, `networkResponseDetails`, `formatNetworkResponsePreview`,
`formatCurlCommand`). The CLI/MCP equivalents are `logs --kind network` and
`network_mock`.

## Layout

The **Layout** tab inspects the active app's accessible controls and spatial
overlays.

- **Control list:** number of controls, role, label and `x, y · width×height`
  in app pixels. Hovering a row highlights it on the device; selecting a row
  focuses the reticle and summary; **Refresh** re-reads `inspect()`. The list
  refreshes every 350 ms while the Layout tab, bounds overlay or picker is
  active.
- **Layout bounds:** toggle **Show Layout Bounds** (or the header **Bounds**
  chip) to draw colored boxes and role/label tags over every control on the
  framebuffer. Hovering a control shows a single highlighted box with its size.
  The same data is available from `inspect --tree --bounds`, including
  `diagnostics` for zero-size, offscreen and clipped controls (including parent
  clipping).
- **Crosshair element picker (Wave 8):** click **Crosshair** in the Layout
  toolbar to arm the picker. Hovering over the device screen shows a reticle
  with a ring, crosshair lines and a live label naming the control under the
  pointer (or cursor coordinates when empty); a hit turns green. Clicking
  selects the control in the Layout list and shows its role, label and size.
  Clicking empty space clears the selection. Press `Esc` or toggle **Crosshair**
  again to disarm it. The screen switches to a crosshair cursor while armed.
- **Safe-Area Guides & 8pt Grid:** enable **Safe Areas & 8pt Grid** in the
  Layout toolbar (also available from Device settings) to overlay:
  - pink/cyan safe-area bands with dimension pills in **pt** (iOS) or **dp**
    (Android), including left/right bands in landscape;
  - a crisp **8pt/8dp** minor grid, a **32pt/32dp** major grid, and dashed
    center axes;
  - the usable safe-area rectangle with a `Safe W×Hunit · 8unit grid` label;
  - folded-device hinge crease guides when a foldable is unfolded (one or more
    vertical creases, or horizontal on a single-hinge landscape fold).

  Geometry helpers (`computeSafeAreaGeometry`, `renderSafeAreaOverlay`,
  `renderSafeAreaGuides`) live in [`web/system.ts`](../web/system.ts);
  overlays are positioned over the framebuffer and scale with resize,
  rotation, fold and orientation changes.

## Performance

The **Performance** tab shows live frame pacing and memory data from the
active app, sampled from real browser animation callbacks. It polls every
250 ms while visible; outside active sampling Web Sim only briefly probes
panel refresh cadence on visibility changes rather than running an idle
animation loop.

- **KPI row:** **FPS**, **Avg Frame**, **P95**, **Jank**, and **Heap / Mem**
  (JS heap and/or guest memory telemetry when the runtime reports it). FPS and
  P95 are tiered `good` / `warn` / `poor`; the Jank KPI reports frames over
  20 ms, long frames over 33 ms and dropped frames in its tooltip.
- **60-frame sparkline:** an SVG chart of the rolling 60-frame history with
  one bar per frame colored green (`≤16.6ms`), amber (`16.6–33.3ms`) or red
  (`>33.3ms`), dashed threshold lines at **16.6 ms (60 fps)** and **33.3 ms
  (30 fps)** and a connecting polyline. The header badge shows rounded FPS;
  the summary line reports total frames, p50, `>33ms`, dropped frames and both
  Wave 8 jank counts.
- **Wave 8 jank split:** separate counters for frames **over 16.7 ms** and
  **over 33.3 ms** (`>16.7ms N · >33.3ms N`), alongside the historical
  >20 ms/>33 ms/dropped counters retained for protocol compatibility.
- **Breakdown bar:** a horizontal bar splitting recent frame time into
  **Guest** (guest/runtime work), **Paint** (approximated canvas/paint cost)
  and **Idle** percentages derived from the 60-frame history. Hovering shows
  guest, paint and idle milliseconds; the values match
  `computeFrameBreakdown`.
- **Actions:** **Copy Report JSON** copies the full report (timestamp, app,
  device, runtime, stats, jank counts and breakdown); **Reset Metrics** clears
  the frame meter; **Export CSV** downloads `performance-<timestamp>.csv` with
  the CSV columns (`timestamp, app, device, runtime, fps, avgFrameMs,
  p50FrameMs, p95FrameMs, maxFrameMs, jankFrames, jank16Frames, jank33Frames,
  longFrames, droppedFrames, totalFrames, guestBytes, jsHeapBytes, history`);
  **Export JSON** downloads `performance-<timestamp>.json` with the full report
  and breakdown.

For scripted and repeatable measurements use `performance <ms> --detailed` or
`sim_performance` (`detailed: true`) and read the
[timing fields](oil-device.md#time-interactions-during-a-sample). Browser
callbacks estimate presentation opportunities, not physical panel scanout or
input-to-photon latency.

## Vision deficiency filters

**Vision Simulation** in Device settings applies a color-vision filter to the
device screen only, so you can preview an app under different color vision
conditions without changing guest colors or exported raw pixels.

| Mode | Effect |
| --- | --- |
| `none` | Default rendering. |
| `protanopia` | Red-blind simulation matrix. |
| `deuteranopia` | Green-blind simulation matrix. |
| `tritanopia` | Blue-blind simulation matrix. |
| `achromatopsia` | Monochrome luminance matrix. |
| `high-contrast` | Boosted contrast with reduced saturation. |

Filters are applied with SVG `feColorMatrix` definitions (`#vision-filter-defs`)
and CSS filters on the screen element, which receives
`data-vision-filter="<mode>"`. The selected mode persists in workspace
preferences. The helper functions (`normalizeVisionFilter`,
`visionFilterCss`, `visionFilterMatrix`, `renderVisionFilterDefs`,
`applyVisionFilter`) are in [`web/dom.ts`](../web/dom.ts).

## Multi-device comparison switcher

The header contains a **Compare preset…** selector for quick form-factor
switching without losing the session or re-importing a build. Presets are:

| Preset | Device | Logical size |
| --- | --- | --- |
| Compact Phone | `iphone-se-3` | 375×667 pt, 4.7″ iPhone |
| Large Phone | `iphone-15-pro-max` | 430×932 pt, 6.7″ iPhone |
| Tablet | `ipad-air-11` | 820×1180 pt iPad Air |
| Android | `pixel-7` | 412×914 dp Pixel 7 |

Selecting a preset switches the active device using the same session,
recomputes the display and safe insets, and reports a **delta summary**
(viewport and safe-area changes) in the status area. The selector reflects the
current device when it matches a preset; a custom device can still be chosen
from the full device picker (`D`). Preset resolution helpers live in
[`web/dom.ts`](../web/dom.ts) (`resolveDevicePreset`, `devicePresetForDevice`,
`computeDevicePresetDelta`, `formatDevicePresetDelta`).

## Verification

The inspector, vision helpers, performance math and preset switcher are
covered without a live browser by
[`tests/simulator-parity-wave8.test.mjs`](../tests/simulator-parity-wave8.test.mjs)
and [`tests/simulator-parity-wave7.test.mjs`](../tests/simulator-parity-wave7.test.mjs).
For automated checks use the CLI/MCP commands `inspect --tree --bounds`,
`audit`, `performance --detailed`, `screenshot --compare` and `network_mock`
documented in the [agent reference](agent-reference.md).
