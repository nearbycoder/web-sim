# CLI and MCP reference

This is the command-by-command reference for the Web Sim agent interfaces. The
CLI lives in [`agent/cli.mjs`](../agent/cli.mjs), the MCP server in
[`agent/mcp.mjs`](../agent/mcp.mjs), and both share the strict schemas in
[`agent/protocol.mjs`](../agent/protocol.mjs). Every command exported by that
protocol has a section below. Run `node scripts/check-docs.mjs` after changing
a command; it fails if this page drifts from the protocol.

- **Source checkout:** `node agent/cli.mjs <command>` and
  `node /absolute/path/agent/mcp.mjs` over stdio.
- **Desktop download:** use the `web-sim` executable in place of
  `node agent/cli.mjs`, and configure MCP with `["mcp", "--serve"]`. See the
  [desktop guide](desktop.md) and [agent platforms guide](agent-platforms.md).

## CLI conventions

```sh
node agent/cli.mjs <command> [positionals] [options] [--session ID] [--json]
```

- `--session ID` / `-s ID` selects a tab. When a command can use a session,
  the CLI falls back to `WEB_SIM_SESSION`. With multiple tabs open, tab-scoped
  commands require one of those two values. `sessions`, `apps`, `devices` and
  `open` do not use a session.
- Output is indented JSON by default. `--json` prints compact single-line JSON
  for scripts; errors go to standard error. Screenshot CLIs also write their
  PNG to the output path and return that path in `result.path`.
- Coordinates default to full-resolution app pixels. `--units px|points|normalized`
  selects pixels, logical device points/dp, or normalized `0`–`1` coordinates.
  Durations are milliseconds.
- Boolean options are flags (`--launch`, `--framed`, `--tree`, `--bounds`,
  `--regex`, `--enrolled`, `--match`, `--fail`, `--cancel`, `--stop`,
  `--detailed`). Negative numeric values use `=`, for example `--ax=-0.85`.
- JSON-valued fields (`--settings`, `--payload`, `--headers`, `--steps`) accept
  a JSON string in the CLI and the corresponding object/array over MCP. `steps`
  passed to `batch` as a positional is a JSON array string.
- `help` or `--help` prints usage. `web-sim help <command>` prints one command.
- Exit codes are `0` (success), `1` (general error) and `2` (assertion failure or wait timeout).
- Shell completion scripts are generated with `web-sim completion bash|zsh|fish`:

```sh
node agent/cli.mjs completion bash
node agent/cli.mjs completion zsh
node agent/cli.mjs completion fish
```

`completion` accepts exactly `bash`, `zsh` or `fish`; other values exit with
code `1`. The completions include every protocol command plus the CLI-only
`run`, `help` and `completion` commands and all protocol flags.

### CLI-only commands

| Command | Behavior |
| --- | --- |
| `help [command]` | Show global help or options for one command. `--help` / `-h` also works. |
| `completion bash\|zsh\|fish` | Print a shell completion script. |
| `run file.json` | Read a JSON array of steps and run them in order. Each step has a flat shape (`{"command":"tap","label":"Continue"}`) with optional `session`; a step's own session wins over the inherited one. Stops on the first failure, printing one `{step, command, result}` record per completed command. Exit code `2` for an assertion or wait timeout, `1` for other failures. |

The `batch` protocol command is the transport-independent equivalent of a
checked sequence. It accepts either nested `{ "command": "tap", "args": { ... } }`
or flattened step objects, and returns per-step latency and structured results.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Command completed. This includes `assert` with `ok: true`, a successful `batch`, and `screenshot --compare` even when `compare.match` is `false`; inspect the returned comparison fields. |
| `1` | General failure: invalid arguments, unknown command or shell, offline server, unsupported gesture or target, tool/runtime error, or a failed `batch` step that was not an assertion/wait timeout. |
| `2` | Assertion failure or timeout (`assert` returns `ok: false`, or `wait` throws `Wait timed out`), including `batch`/`run` containing such a failure. The structured CLI result is printed to standard output when available. |

## MCP tools and resources

Start the stdio server with `node /absolute/path/to/web-sim/agent/mcp.mjs`
(source) or `web-sim mcp --serve` (desktop). Tool names are `sim_<command>`,
with one exception: `audit` is exposed as **`sim_accessibility_audit`**. Tool
annotations mark read-only commands with `readOnlyHint: true` and mark session
changes and `clear_data` with `destructiveHint: true`.

Results are returned as a text JSON content block. `sim_screenshot` also
returns a separate `image/png` content block; `sim_record` omits the base64
payload and reports `hasData` instead. `sim_assert` and `sim_batch` set
`isError: true` when their payload has `ok: false`. Relative file paths for
`screenshot.compare`, `screenshot.diffOut`, `picker_respond.file` and
`location.route` resolve on the MCP host machine.

### MCP resources

| URI | Contents |
| --- | --- |
| `web-sim://sessions` | JSON array of connected tabs with session IDs, apps and device profiles (same data as `sessions`). |
| `web-sim://devices` | JSON array of available display profiles and dimensions (same data as `devices`). |
| `web-sim://active/tree` | JSON `{session, ...inspect}` with `tree: true` and `bounds: true`, returning the live view hierarchy, bounds diagnostics and bounds summary. Uses `WEB_SIM_SESSION` when multiple tabs are open; errors if there is no tab or the tab is ambiguous. |

## Command summaries

Read-only commands: `sessions`, `apps`, `devices`, `status`, `inspect`,
`screenshot`, `events`, `notifications`, `logs`, `wait`, `assert`, `audit`,
`performance`.

Input ordering: `tap`, `touch`, `swipe`, `text`, `key` and `perform` are
input-lane commands. `performance` runs in an observation lane; other commands
wait for both observations and preceding input, so a separate process can send
input during a sample. See [timing notes](oil-device.md#time-interactions-during-a-sample).

---

### `sessions`

MCP tool: `sim_sessions` · read-only. List connected tabs with their session
IDs, active app and device profile. CLI: `sessions`. No options.

```sh
node agent/cli.mjs sessions --json
```

### `apps`

MCP tool: `sim_apps` · read-only. List builds in the server library and their
supported device platforms and artifacts. CLI: `apps`. No options.

### `install`

MCP tool: `sim_install` · mutating. Install a local Android APK or ARM64 iOS
device build (`.ipa`, `.app.zip`, `-iOS-unsigned.zip`) into the server library.

| Field | CLI | Meaning |
| --- | --- | --- |
| `path` | positional `path` or `--path` | Local build path. Required. |
| `launch` | `--launch` | Switch the selected tab to the build after installing. Default `false`; without it the library refreshes only. |
| `session` | `--session ID` | Target tab. Omit when installing before any tab is open and not launching. |

With no tab open and no `--launch`, the build is stored in the server library.
With no connected tab and `--launch`, routing fails as offline. Only `--launch`
switches to the app.

### `devices`

MCP tool: `sim_devices` · read-only. Find display profiles by build, name, ID,
family or resolution.

| Field | CLI | Meaning |
| --- | --- | --- |
| `search` | positional `search` or `--search` | Free-text match on model, manufacturer, family or resolution. |
| `app` | `--app ID` | Restrict to devices compatible with a server build ID. |
| `os` | `--os ios\|android` | Restrict to one platform. |

Results include app pixel/logical dimensions, scale, inner display metrics for
foldables and Android `densityDpi`.

### `open`

MCP tool: `sim_open` · mutating. Start an isolated headless Chromium tab with
a disposable profile and return its `session` ID.

| Field | CLI | Meaning |
| --- | --- | --- |
| `app` | positional `app` or `--app` | Build ID to start. Optional. |
| `device` | positional `device` or `--device` | Device profile. Omit to select a compatible model. |
| `fold` | `--fold open\|closed` | Initial foldable panel state. |
| `orientation` | `--orientation portrait\|landscape` | Initial orientation. |

Only sessions created by `open` can be closed with `close`. Set
`WEB_SIM_CHROME` on the server when Chrome/Chromium is outside its search path.

### `close`

MCP tool: `sim_close` · mutating. Close a headless tab created by `open` and
discard its temporary profile.

| Field | CLI | Meaning |
| --- | --- | --- |
| `session` | positional `session` or `--session` | Required headless session ID. Cannot close a manually opened tab. |

Closing the currently selected session clears the CLI's inherited session.

### `status`

MCP tool: `sim_status` · read-only. Return the live runtime label (`ios`,
`apk`, `compose`, `unity`, `android`, `swift`, `system`, `web`), app and device
identity, frame dimensions, scale, safe insets, performance counters and
readiness. Optional `session` (`--session`). No other options.

### `launch`

MCP tool: `sim_launch` · mutating. Select an app and/or device in an existing
tab. An app-only launch switches models when required; explicit app + device
pairs must be compatible.

| Field | CLI | Meaning |
| --- | --- | --- |
| `app` | positional `app` or `--app` | Build ID. |
| `device` | positional `device` or `--device` | Device profile. |
| `fold` | `--fold open\|closed` | Panel state for a foldable target. |
| `orientation` | `--orientation portrait\|landscape` | Target orientation (landscape-only builds are respected). |
| `session` | `--session ID` | Target tab. |

### `rotate`

MCP tool: `sim_rotate` · mutating. Rotate 90° or set an explicit orientation,
respecting landscape-only builds.

| Field | CLI | Meaning |
| --- | --- | --- |
| `orientation` | positional `orientation` or `--orientation portrait\|landscape` | Omit to toggle 90°. |
| `session` | `--session ID` | Target tab. |

### `fold`

MCP tool: `sim_fold` · mutating. Set the hinge angle on a foldable device.
`0` is closed and `180` is open. CLI positional `angle` (or `--angle`) accepts
a number or the aliases `open` (`180`) and `closed` (`0`). Requires a foldable
device (`This device has no hinge.` otherwise). Optional `session`.

### `restart`

MCP tool: `sim_restart` · mutating. Relaunch the current app without erasing
its saved data. Optional `session`. On Home with no running app the browser
returns to the launch state.

### `inspect`

MCP tool: `sim_inspect` · read-only. Read accessible text, labels, controls and
bounds from the live app. Use screenshots for canvas-only games.

| Field | CLI | Meaning |
| --- | --- | --- |
| `tree` | `--tree` | Include a formatted view-hierarchy string. |
| `bounds` | `--bounds` | Include bounds diagnostics and `boundsSummary`. |
| `session` | `--session ID` | Target tab. |

Plain `inspect` returns text, controls and description. With `--tree`, the
result adds `tree` (indented hierarchy with viewport/group/control labels and
bounds annotations). With `--bounds`, it adds `diagnostics` (issues such as
`zero-size`, `offscreen`, `clipped`, including parent clipping reasons) and
`boundsSummary` (`viewport`, `controls`, `zeroSize`, `offscreen`, `clipped`,
`total`). The MCP tool takes the same booleans as `tree` and `bounds`.

```sh
node agent/cli.mjs inspect --tree --bounds
```

### `screenshot`

MCP tool: `sim_screenshot` · read-only. Read the current framebuffer as PNG.
CLI positional `out` (or `--out`), or `--max-width N` for a scaled image.

| Field | CLI | Meaning |
| --- | --- | --- |
| `maxWidth` | `--max-width N` | Downscale so width is at most `N` pixels. Full size by default. |
| `framed` | `--framed` | Composite the framebuffer inside the device bezel with cutouts and buttons. |
| `compare` | `--compare FILE` | Compare the captured PNG against a baseline file. |
| `diffOut` | `--diff-out FILE` | Write a visual diff PNG. Requires `compare`. |
| `session` | `--session ID` | Target tab. |

Comparison adds `compare` (`match`, `diffPixels`, `diffPercentage`,
`changedBBox`, optional `diffPath`, dimension/error fields), plus top-level
`diffPixels`, `diffPercentage`, `changedBBox` and optional `diffPath`. Changed
pixels in the diff image are red. MCP returns the screenshot as an `image/png`
content block and comparison metadata in the JSON block.

```sh
node agent/cli.mjs screenshot screen.png --compare baseline.png --diff-out diff.png
```

### `perform`

MCP tool: `sim_perform` · mutating. Invoke an accessibility action advertised
by `inspect` on exactly one visible, enabled control. Fails on missing,
ambiguous or unsupported targets without sending a coordinate tap.

| Field | CLI | Meaning |
| --- | --- | --- |
| `label` | positional `label` or `--label` | Exact control label. Required. |
| `action` | positional `action` or `--action` | `click`, `longClick`, `scrollForward` or `scrollBackward`. |
| `session` | `--session ID` | Target tab. |

### `tap`

MCP tool: `sim_tap` · mutating. Tap or long-press at coordinates or on one
accessible label. Supply either `(x, y)` or `label`, never both.

| Field | CLI | Meaning |
| --- | --- | --- |
| `x`, `y` | positionals `x y` or `--x/--y` | Coordinates in the selected units. Both required for coordinates. |
| `label` | `--label TEXT` | Match one visible, enabled control by label. |
| `units` | `--units px\|points\|normalized` | Default `px`. |
| `duration` | `--duration MS` | Press duration; default `65`. Longer values perform a long press. |
| `session` | `--session ID` | Target tab. |

### `touch`

MCP tool: `sim_touch` · mutating. Hold one or more fingers across calls for
continuous drags and multi-touch. Start with `down`, send zero or more `move`
actions, then `up` or `cancel`.

| Field | CLI | Meaning |
| --- | --- | --- |
| `action` | positional `action` | `down`, `move`, `up` or `cancel`. |
| `x`, `y` | positionals `x y` or `--x/--y` | Required for `down` and `move`; optional for `up`/`cancel`. |
| `finger` | `--finger N` | Finger identifier; defaults to finger `1`. `2` controls the second contact on Unity/multi-touch guests. |
| `units` | `--units px\|points\|normalized` | Default `px`. |
| `session` | `--session ID` | Target tab. |

`status` reports `secondTouch` while a second contact is held. `cancel` releases
a held contact without a lift.

### `swipe`

MCP tool: `sim_swipe` · mutating. Drag from `(x, y)` to `(toX, toY)` over a
duration, optionally holding before lift (for example 320 ms for recent apps).

| Field | CLI | Meaning |
| --- | --- | --- |
| `x`, `y`, `toX`, `toY` | positionals `x y toX toY`, or `--x/--y/--to-x/--to-y` | Endpoints in the selected units. Required. |
| `units` | `--units px\|points\|normalized` | Default `px`. |
| `duration` | `--duration MS` | Drag duration; default `330`. |
| `hold` | `--hold MS` | Hold time before lifting; default `0`. |
| `session` | `--session ID` | Target tab. |

### `pinch`

MCP tool: `sim_pinch` · mutating. Two-finger pinch, zoom or rotate around a
center (or the screen center), delivered natively to iOS
(`UIPinchGestureRecognizer`/`UIRotationGestureRecognizer`), Android
(`MotionEvent`/`ScaleGestureDetector`) or fallback handlers.

| Field | CLI | Meaning |
| --- | --- | --- |
| `scale` | positional `scale` or `--scale` | Scale factor, `0.1`–`10` (`1` = no zoom). Required. |
| `cx`, `cy` | positionals `cx cy` or `--cx/--cy` | Optional center; both must be supplied together. |
| `units` | `--units px\|points\|normalized` | Default `px`. |
| `duration` | `--duration MS` | Default `320`. |
| `rotation` | `--rotation DEG` | Rotation in degrees; default `0`. |
| `session` | `--session ID` | Target tab. |

Returns `ok`, `scale`, `rotation`, `center`, `units`, and dispatch `mode`
(`pointer`, `multiTouch`, `pinch` or `scroll`).

### `key`

MCP tool: `sim_key` · mutating. Send a physical/navigation key by
`KeyboardEvent.code` or platform key name.

| Field | CLI | Meaning |
| --- | --- | --- |
| `code` | positional `code` or `--code` | `Enter`, `Escape`, `Space`, `Tab`, `Backspace`, `Back`, `Home`, `Recents`, `Lock`, `Notifications`, `Launch`, `VolumeUp`, `VolumeDown`, `Mute`, `ArrowUp/Down/Right/Left`, `KeyA`–`KeyZ`, or `Digit0`–`Digit9`. |
| `duration` | `--duration MS` | Key hold duration; default `55`. |
| `session` | `--session ID` | Target tab. |

### `text`

MCP tool: `sim_text` · mutating. Enter text through the active app's input
adapter. On iOS reading guests, accepts a simulated spoken answer.

| Field | CLI | Meaning |
| --- | --- | --- |
| `value` | positional `value` or `--value` | Text to enter. |
| `session` | `--session ID` | Target tab. |

Fails with `This app does not support text entry.` when no editable target is
focused.

### `system`

MCP tool: `sim_system` · mutating. Show a simulated device surface or unlock
the screen.

| Field | CLI | Meaning |
| --- | --- | --- |
| `screen` | positional `screen` or `--screen` | `home`, `recents`, `lock`, `unlock`, `notifications`, `quick`, `settings`, `library` or `clock`. `quick` is iOS Control Center / Android Quick Settings. |
| `session` | `--session ID` | Target tab. |

### `events`

MCP tool: `sim_events` · read-only. Read recent lifecycle, permission, input,
device and push events. Poll incrementally with `after`.

| Field | CLI | Meaning |
| --- | --- | --- |
| `app` | `--app ID` | Filter to one app. |
| `after` | `--after N` | Only events with sequence greater than `N`; default `0`. |
| `limit` | `--limit N` | Maximum events; default `30`. |
| `session` | `--session ID` | Target tab. |

### `permission`

MCP tool: `sim_permission` · mutating. Get or set a simulated app permission.
A decision of `request` opens a device prompt.

| Field | CLI | Meaning |
| --- | --- | --- |
| `app` | positional `app` or `--app` | App ID. Omit for MCP or use `--permission` without an app positional. |
| `permission` | positional `permission` or `--permission` | `notifications`, `location`, `camera`, `microphone` or `contacts`. Required. |
| `decision` | positional `decision` or `--decision` | `granted`, `denied`, `ask`, or `request`. Omit to query the current decision. |
| `session` | `--session ID` | Target tab. |

CLI positional order is `permission <app> <permission> [decision]`. Use named
options when the app is omitted.

### `push`

MCP tool: `sim_push` · mutating. Inject a local APNs-, FCM- or simple
`{title,body,data}`-shaped payload to an installed app. Honors simulated
notification permissions. Does not register a real push token.

| Field | CLI | Meaning |
| --- | --- | --- |
| `app` | positional `app` or `--app` | App ID. |
| `payload` | positional JSON or `--payload` | JSON payload object. |
| `session` | `--session ID` | Target tab. |

### `notifications`

MCP tool: `sim_notifications` · read-only. Return simulated notifications and
badge counts for the device. Optional `session`.

### `open_notification`

MCP tool: `sim_open_notification` · mutating. Tap a specific notification or
the newest one; opens its app and delivers attached data.

| Field | CLI | Meaning |
| --- | --- | --- |
| `id` | positional `id` or `--id` | Notification ID. Omit for the newest notification. |
| `session` | `--session ID` | Target tab. |

### `configure`

MCP tool: `sim_configure` · mutating. Change virtual device conditions and
broadcast them to compatible apps. CLI positional JSON object or `--settings`.

```sh
node agent/cli.mjs configure '{"networkProfile":"3g","dark":true,"locale":"ja-JP","hour24":true}'
```

`settings` accepts optional fields: `battery` (number), `charging`, `online`,
`wifi`, `airplane`, `dark`, `quiet`, `reduceMotion`, `lowPower`, `boldText`,
`increaseContrast`, `reduceTransparency` (booleans), `latitude`, `longitude`,
`fontScale`, `latencyMs` (0–10,000), `kbps`, `clockMs`, `appearance`
(`light|dark|system`), `hour24`, `networkProfile`
(`normal|lte|3g|edge|lossy|offline`), `locale`, `timeZone`, and `route`
(`off|walk-sf|bike-nyc|drive-tokyo|freeway`). Nested objects or unknown keys
fail validation. `session` is a sibling option on `configure`, not a field
inside `settings`. `route` here is the device location-route setting; use the
`location` command for GPS route playback presets or GPX.

### `shake`

MCP tool: `sim_shake` · mutating. Simulate a device shake and notify the
foreground app. Optional `session`. No options.

### `biometrics`

MCP tool: `sim_biometrics` · mutating. Enroll/unenroll Face ID/Touch ID or
trigger a match, fail or cancel result. At most one of `match`, `fail` and
`cancel` may be supplied.

| Field | CLI | Meaning |
| --- | --- | --- |
| `enrolled` | `--enrolled` (true) | Set enrollment state. CLI flag enables enrollment; MCP accepts `false` to unenroll. |
| `match` | `--match` | Deliver a matching authentication result. |
| `fail` | `--fail` | Deliver a mismatched result. |
| `cancel` | `--cancel` | Cancel an authentication prompt. |
| `session` | `--session ID` | Target tab. |

### `open_url`

MCP tool: `sim_open_url` · mutating. Deliver an inbound deep link or Universal
Link URL to the active app. URL must be a valid absolute URL or have a scheme.

| Field | CLI | Meaning |
| --- | --- | --- |
| `url` | positional `url` or `--url` | URL to deliver. |
| `session` | `--session ID` | Target tab. |

### `clipboard`

MCP tool: `sim_clipboard` · mutating. Read or write the simulated device
clipboard. A `set` action requires `text`; `get` ignores it.

| Field | CLI | Meaning |
| --- | --- | --- |
| `action` | positional `action` or `--action` | `get` or `set`. |
| `text` | positional `text` or `--text` | Clipboard text for `set`. |
| `session` | `--session ID` | Target tab. |

### `clear_data`

MCP tool: `sim_clear_data` · mutating. Clear persisted storage and cookies for
the active or specified app and restart it. The installed package remains.

| Field | CLI | Meaning |
| --- | --- | --- |
| `app` | positional `app` or `--app` | App ID; defaults to the active app. |
| `session` | `--session ID` | Target tab. |

### `motion`

MCP tool: `sim_motion` · mutating. Set simulated accelerometer, gyroscope and
attitude sensors from a preset or explicit values.

| Field | CLI | Meaning |
| --- | --- | --- |
| `preset` | positional `preset` or `--preset` | `flat`, `portrait`, `landscape-left`, `landscape-right` or `face-down`. |
| `ax`, `ay`, `az`, `gx`, `gy`, `gz`, `roll`, `pitch`, `yaw` | `--ax` … `--yaw` | Explicit numeric values; use `=` for negatives (e.g. `--ax=-0.85`). |
| `session` | `--session ID` | Target tab. |

Omit all fields to read the current motion state.

### `logs`

MCP tool: `sim_logs` · read-only. Read recent simulator events and sanitized
guest network traffic logs.

| Field | CLI | Meaning |
| --- | --- | --- |
| `kind` | positional `kind` or `--kind` | `all` (default), `events` or `network`. |
| `limit` | `--limit N` | Default `50`. |
| `after` | `--after N` | Incremental cursor; default `0`. |
| `session` | `--session ID` | Target tab. |

### `picker_respond`

MCP tool: `sim_picker_respond` · mutating. Respond to an open photo, media or
document picker. Supply exactly one of `sample`, `file`, `dataBase64`, or set
`cancel: true`.

| Field | CLI | Meaning |
| --- | --- | --- |
| `sample` | positional `sample` or `--sample` | Built-in Virtual Camera photo: `sunset`, `receipt`, `qr`, `diagram` or `portrait`. |
| `file` | `--file PATH` | Local file path. Must serialize to at most 10 KiB; larger files fail before sending. |
| `dataBase64` | `--data-base64 BASE64` | Inline file bytes (at most 10 KiB). |
| `cancel` | `--cancel` | Cancel the active picker without selecting files. |
| `fileName` | `--file-name NAME` | Override filename for inline/file responses. |
| `mimeType` | `--mime-type TYPE` | Override MIME type. |
| `session` | `--session ID` | Target tab. |

### `record`

MCP tool: `sim_record` · mutating. Start, stop or inspect screen recording of
the live device canvas.

| Field | CLI | Meaning |
| --- | --- | --- |
| `action` | positional `action` or `--action` | `start`, `stop` or `status`. |
| `out` | `--out FILE` | CLI-only: write the recorded clip to this path when stopping. |
| `session` | `--session ID` | Target tab. |

MCP returns recording metadata and `hasData`; it does not return the clip
base64 in the tool payload. Use the CLI with `--out` to save a clip.

### `network_mock`

MCP tool: `sim_network_mock` · mutating. Register, list or clear per-session
URL network mock rules.

| Field | CLI | Meaning |
| --- | --- | --- |
| `action` | positional `action` or `--action` | `add`, `register` (alias of `add`), `list` or `clear`. |
| `id` | `--id ID` | Rule identifier. Optional for `add` (auto-generated); when set, replaces an existing rule with the same ID. For `clear`, removes only that ID. |
| `url` | `--url URL` | Required for `add`/`register`. Substring or regular expression. |
| `matchMode` | `--match-mode substring\|regex` | Match mode; default `substring`. `--regex` is an alias for `regex`. Invalid regular expressions fail before sending. |
| `status` | `--status N` | HTTP status; default `200`. |
| `headers` | `--headers JSON` | JSON object of response headers; default `{}`. |
| `body` | `--body TEXT` | Response body text; default `""`. |
| `delayMs` | `--delay-ms N` | Artificial delay; default `0`. |
| `session` | `--session ID` | Target tab. |

`add`/`register` return `rule`, `rules`, `count`; `list` returns `rules`,
`count`; `clear` returns `removed`, `rules`, `count`. Clearing without `id`
removes all rules.

```sh
node agent/cli.mjs network_mock add --url 'https://api.example.test/v1' \
  --match-mode regex --status 201 --body '{"ok":true}' --delay-ms 25
```

### `location`

MCP tool: `sim_location` · mutating. Start or stop simulated GPS route
playback along a preset (`walk`, `drive`, `run`, `city-loop`) or a GPX file.
Presets loop; GPX routes play once over their computed duration.

| Field | CLI | Meaning |
| --- | --- | --- |
| `route` | `--route VALUE` | Preset name, path to a GPX file, or inline GPX XML. CLI/MCP read a non-preset path as a local file (MCP host path for MCP). Required unless `stop` is true. |
| `gpx` | `--gpx XML` | Inline GPX XML. CLI/MCP may populate this from a route file. |
| `speed` | `--speed N` | Speed multiplier; default `1`. |
| `stop` | `--stop` | Stop active playback. |
| `session` | `--session ID` | Target tab. |

Start returns `action: "start"`, `active`, `route`, `source` (`preset`/`gpx`),
`points`, `loop`, `speed`, `baseSpeedMps`, `speedMps`, `totalMeters`,
`durationMs`, `intervalMs` (100) and initial `position`. Stop returns
`stopped`, `route`, `source`, `speed`, `elapsedMs` and final `position`, or
`stopped: false` when nothing was playing. GPX points may use `trkpt`, `rtept`
or `wpt` with `lat`/`lon`.

```sh
node agent/cli.mjs location --route walk --speed 2
node agent/cli.mjs location --route walk --stop
```

### `wait`

MCP tool: `sim_wait` · read-only. Wait for a live framebuffer and for optional
conditions to pass. Fails on timeout with exit code `2` (`Wait timed out`).

| Field | CLI | Meaning |
| --- | --- | --- |
| `delay` | positional `delay` or `--delay MS` | Initial wait before polling; default `0`. |
| `timeout` | `--timeout MS` | Maximum wait; default `15000` (`100`–`60000`). |
| `app`, `device`, `runtime`, `fold`, `orientation`, `screen` | matching flags | Optional launch/observation predicates. `runtime` accepts `android`, `apk`, `unity`, `swift`, `compose`, `ios`, `system`, `web`; `screen` accepts `app`, `home`, `recents`, `lock`, `settings`, `notifications`, `quick`, `library`, `clock`, `permission`. |
| `width`, `height` | `--width N`, `--height N` | Optional framebuffer dimension predicates. |
| `text` | `--text TEXT` | Require visible text. |
| `label` | `--label TEXT` | Require a matching accessible control label. |
| `absent` | `--absent TEXT` | Require text to be absent. |
| `session` | `--session ID` | Target tab. |

```sh
node agent/cli.mjs wait --text "Loaded" --label "Done" --absent "Loading" --timeout 5000
```

### `assert`

MCP tool: `sim_assert` · read-only. Assert visible text, a control label,
absence of text, control count, runtime or orientation with polling. Requires
at least one condition; all supplied conditions must pass.

| Field | CLI | Meaning |
| --- | --- | --- |
| `text` | `--text TEXT` | Require visible text. |
| `label` | `--label TEXT` | Require visible enabled control label. |
| `absent` | `--absent TEXT` | Require text to be absent. |
| `count` | `--count N` | Require exactly `N` inspectable controls. |
| `runtime` | `--runtime NAME` | Require the active runtime label. |
| `orientation` | `--orientation portrait\|landscape` | Require display orientation. |
| `timeout` | `--timeout MS` | Poll limit; default `15000` (`100`–`60000`). |
| `session` | `--session ID` | Target tab. |

Passing result includes `ok`, `passed`, `assertions`, `checks`, `failed: []`,
`diff: []`, `observed`, `attempts`, `elapsedMs`, `timeoutMs`, `timedOut: false`.
A failure prints `ok: false`, `failed`, `diff` entries
`{predicate, expected, actual}` and `observed`, and sets CLI exit code `2`
(MCP `isError: true`). `timedOut` is `true` when the timeout elapsed first.

```sh
node agent/cli.mjs assert --text "Saved" --label "Done" --absent "Error" \
  --count 3 --runtime ios --orientation portrait --timeout 5000
```

### `batch`

MCP tool: `sim_batch` · mutating. Run an ordered array of simulator commands in
one call with per-step latency and result reporting.

| Field | CLI | Meaning |
| --- | --- | --- |
| `steps` | positional JSON array or `--steps JSON` | `1`–`200` step objects. Each needs a non-empty `command`. Optional `args` object is merged over the step's own fields (both nested and flat forms are accepted). `batch` cannot be nested; unknown commands fail validation. |
| `stopOnError` | MCP `stopOnError` (boolean; default `true`) | Stop after the first failed step. Over MCP set `false` to continue after failures. The CLI `--stop-on-error` option is typed as text in `cliConfig`, so the default `true` behavior is the reliable CLI path; use MCP or `run` where every failure stops the sequence. |
| `session` | `--session ID` | Initial session inherited by steps that use one; a step's own session takes precedence. `open` updates the session for later steps; `close` clears it when it closes the current session. |

Returns `ok`, `stopOnError`, `completed`, `total`, `failed`, `stopped`,
`totalMs` and `steps` with `{step, command, ok, latencyMs, result?, error?}`.
Assertion failures are recorded with `ok: false` and the failed result. CLI
exit code is `2` if any failed step is an assertion or wait timeout, otherwise
`1` when `ok` is false; MCP sets `isError: true` when `ok` is false.

```sh
node agent/cli.mjs batch '[{"command":"status"},{"command":"tap","args":{"label":"Done"}}]'
```

### `audit`

MCP tool: `sim_accessibility_audit` · read-only. Audit the inspectable scene
for missing accessibility labels, undersized touch targets, overlapping hit
rects and offscreen controls. Optional `session`; no other options.

Returns `ok`, `passed`, `issues`, `summary` (`missingLabels`, `undersized`,
`overlaps`, `offscreen`, `clipped`, `zeroSize`, `total`), `platform`
(`ios`/`android`), `unit` (`pt`/`dp`), `minTouchTarget` (`44pt` on iOS, `48dp`
on Android, in pixels too), `viewport`, `inspectable`, `controlCount`, `app`
and `runtime`. Issue types are `missing-label`, `undersized`, `overlap`,
`offscreen` (reason `viewport` or `clipped`) and `zero-size`. The CLI exits `0`
even when issues are found; check `ok`/`summary` or use `assert`.

```sh
node agent/cli.mjs audit
# MCP: sim_accessibility_audit {}
```

### `quality`

MCP tool: `sim_quality` · mutating. Set interactive Unity rendering quality.
Full-size screenshots request native resolution.

| Field | CLI | Meaning |
| --- | --- | --- |
| `mode` | positional `mode` or `--mode` | `auto`, `native` or `fast`. |
| `session` | `--session ID` | Target tab. |

Only Unity apps allow changing render quality; other runtimes report
`Render quality is adjustable on Unity apps.`

### `performance`

MCP tool: `sim_performance` · read-only. Measure the active app over a real
sample window and report frame rates, long frames and optional detailed
history.

| Field | CLI | Meaning |
| --- | --- | --- |
| `duration` | positional `duration` or `--duration MS` | Sample window; default `3000`. |
| `detailed` | `--detailed` | Include rolling 60-frame history, p50/p95, jank/long/dropped counts, `>16.7ms`/`>33.3ms` jank buckets and JS/guest memory telemetry. |
| `session` | `--session ID` | Target tab. |

To measure input responsiveness, start `performance` in one process and send
input from another process to the same session. `performance` itself does not
send input, and `run` waits for each command so it cannot overlap a sample.
