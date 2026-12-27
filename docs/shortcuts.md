# Keyboard shortcuts, gestures and device chrome

This page is the quick reference for Desktop Web Sim and Browser Studio input,
multi-touch modifiers, the software keyboard, Dynamic Island Live Activities
and Control Center / Quick Settings. The desktop `?` dialog and Studio's guide
sheet show shortened in-app versions. See the [inspector guide](inspector.md)
for the overlays these shortcuts toggle and the
[parity matrix](parity-matrix.md) for where each UI exists.

## Desktop Web Sim keyboard shortcuts

Press **`?`** (when focus is not in a text field) or click the keyboard icon
to toggle the **Keyboard shortcuts** dialog. `Esc` closes it. Single-key
shortcuts are ignored while typing in a host input or when a modal dialog is
open.

| Action | Keys | Notes |
| --- | --- | --- |
| Choose a device | **D** | Opens the device catalog/picker. |
| Rotate device | **O** | Toggles 90°; landscape-only apps stay landscape. |
| Fold or unfold | **U** | Foldable devices only. |
| Device settings | **I** | Opens/closes the Device settings drawer (also Click the toolbar sliders button). |
| Full screen | **F** | Requests browser fullscreen; exits on repeat. |
| Zoom in / out | **+** / **−** | Steps device preview zoom. |
| Fit to window | **0** | Resets zoom. Ignored by Swift source examples. |
| Toggle sound | **M** | Mutes/unmutes simulator audio. |
| Home | **H** | Returns the shell to Home. |
| Lock or unlock | **L** or bezel **Power** button | Sends the `Lock` key; bezel button is keyboard accessible. |
| Notifications | **N** | Opens the notification center / lockscreen notifications view. |
| Restart app | **R** | Restarts the active app without erasing saved data. |
| Save screenshot | **S** or **Ctrl/⌘+S** | Saves a raw PNG. The screenshot menu also has Framed PNG and Copy PNG / Copy Framed PNG. |
| Shake device | **Ctrl/⌘+Shift+Z** | Ignored while typing in a host form/dialog. |
| Developer Inspector | **Ctrl/⌘+Shift+I** | Toggles the Console/Network/Layout/Performance drawer. |
| Soft Keyboard | **Ctrl/⌘+Shift+K** | Toggles the software keyboard; see the Android focus rule below. |
| Keyboard shortcuts | **`?`** | Toggles the shortcuts/how-it-works modal. |
| Close host UI | **Esc** | Closes the layout element picker, screenshot menu, expanded Dynamic Island, help dialog, Device settings or collapsed drawer first. Other `Esc` presses are delivered to the app (ending guest text editing/blurring fields where supported). |

The toolbar also has dedicated buttons for Notifications, Lock/unlock,
Restart, Screenshot (with the screenshot options menu), Record, Appearance,
Developer Inspector, Device settings, Keyboard shortcuts and Full screen.
On-screen Dock buttons provide **Back**, **Home** and **App switcher**; bezel
buttons provide Volume Up/Down, Silent/Mute switch and Home.

## Browser Studio keyboard shortcuts and Command Palette

Browser Studio has its own guide (`?`) and a fuzzy-searchable **Command
Palette**. The palette opens with **Cmd/Ctrl+K** (**Ctrl+K** or **⌘K**, or the
palette button in the toolbar) and also exposes snapshot, share and
device-switch actions that are not single-key shortcuts.

| Action | Keys | Notes |
| --- | --- | --- |
| Command Palette | **Ctrl/⌘+K** | Opens the palette; `↑`/`↓` move, `Enter` runs, `Esc` closes, clicking outside closes. |
| Run test | **Ctrl/⌘+Enter** | Runs the step list when the Run button is available. |
| Rotate | **O** | Rotates the studio device. |
| Fold | **U** | Folds/unfolds foldable devices; shows a notice if the device is not foldable. |
| Device Controls | **I** | Opens/toggles the Device Controls panel. |
| Layout Bounds | **B** | Toggles the layout bounds overlay. |
| Soft Keyboard | **K** or **Ctrl/⌘+Shift+K** | Toggles the software keyboard when the guest is running and not paused. |
| Shortcuts & guide | **`?`** | Opens the Studio guide sheet; `?` again closes it. |
| Close UI | **Esc** | Closes, in order: mini Console/Network drawer, Device Controls, side drawer, expanded preview. |

Single-key shortcuts are disabled while typing in an input, textarea, select,
contenteditable element or the preview canvas. Studio's Command Palette
commands include:

- **Device:** Rotate to portrait/landscape; switch to any device profile.
- **Appearance:** app Light, Dark or System appearance.
- **Inspector:** Show/hide safe-area grid, layout bounds, App Info drawer,
  Inspector drawer, saved-data panel, and the mini Console/Network log drawer.
- **Data:** Export state snapshot, Import state snapshot, Clear app data
  (only while an app is loaded).
- **Share & examples:** Copy shareable state link; open any included example.

The palette filters up to 80 results with fuzzy matching over labels,
keywords and device/example metadata. Studio URL parameters
(`device`, `theme`, `orientation`, `tab`, `app`, `inspector`) round-trip
through the share link so a palette/configuration state can be reopened.

## Multi-touch pinch, rotate and pan

On Desktop Web Sim you can synthesize two fingers with the mouse on the device
screen:

| Gesture | Modifier | Behavior |
| --- | --- | --- |
| Two-finger pinch / rotate | **Alt+drag** | Press Alt and drag the primary mouse button. A second finger mirrors the first around the center (or the previewed pair); dragging farther/closer changes scale, and rotating the pointer around the center changes rotation. Hover with Alt first to preview the two reticles; the second reticle is mirrored. |
| Two-finger pan | **Alt+Shift+drag** | With Alt+Shift held, drag moves both fingers and their center together without changing distance or angle. |

Releasing the mouse sends the end phase; leaving the screen, blurring the
window, changing app/display, or pressing `Esc` cancels an in-progress pinch
safely. For touchscreens, native two-pointer touch input is also forwarded
when the guest supports multi-touch.

The gesture is dispatched natively according to the active runtime: iOS
`UIPinchGestureRecognizer` / `UIRotationGestureRecognizer`, Android
`MotionEvent` multi-pointer / `ScaleGestureDetector`, Unity pointer pairs, or
a fallback scroll/zoom handler. The same action is scriptable with the
[pixel or normalized coordinates](agent-reference.md#pinch):

```sh
node agent/cli.mjs pinch 1.75 0.5 0.5 --units normalized --rotation 25
node agent/cli.mjs touch down 0.2 0.84 --units normalized
node agent/cli.mjs touch down 0.8 0.62 --units normalized --finger 2
```

## Soft Keyboard

Toggle the software keyboard with the toolbar keyboard button or
**Ctrl/⌘+Shift+K** (or **K** / **Ctrl+⌘+Shift+K** in Studio). On iOS it is
available whenever the app is running. On Android it only opens when a guest
text field is focused; otherwise Web Sim shows
`Focused Android text field to use the software keyboard.` Host text fields
receive input through the guest input adapter; the on-screen keyboard matches
the focused field.

- **Predictive suggestion bar:** three live suggestions appear above the
  letter/number/symbol rows, based on the current partial word, common
  contractions and next-word pairs. Tapping a suggestion replaces the partial
  word and adds a trailing space (unless one is already present); suggestions
  update on input and caret moves. The bar hides in emoji mode.
- **Emoji picker:** switch to the emoji layout to browse Smileys, Gestures,
  Objects and Symbols categories and insert Unicode emoji into iOS or Android
  fields; return to letters with ABC/123.
- **Long-press accents:** hold **a, e, i, o, u, c** or **n** for **400 ms**
  (`LONG_PRESS_ACCENT_DELAY_MS`). A popup lists the available accents for that
  letter (for example `a` → `ä á à â ã å æ`, `c` → `ç ć č ĉ ċ`, `n` → `ñ ń ň ņ`).
  Tap an accent to insert it; Shift inserts the uppercase accented form. A
  normal short tap inserts the base letter. Hiding/disposing the keyboard
  cancels pending timers, and the popup never inserts both the base and the
  accent.
- **Spacebar cursor scrubbing:** drag horizontally on the **spacebar**. After a
  **4 px** threshold (`SPACEBAR_SCRUB_THRESHOLD_PX`), dragging moves the caret
  proportionally to horizontal distance across the focused field (at least one
  character beyond the threshold), updates suggestions, and marks the spacebar
  as scrubbing. Releasing after a scrub does **not** insert a space; a normal
  tap still inserts one.
- **Hold-to-repeat Backspace:** hold Backspace to delete once, wait **380 ms**
  and then repeat every **65 ms** while held. Pointerup, pointercancel and
  hiding the keyboard stop the repeat timer.
- **Key callouts:** on iOS, holding a key shows a 160 ms key callout above it
  unless Reduce Motion is enabled. Android suppresses this iOS-style callout.

The `SoftKeyboard` state, accent popup and spacebar-scrub helpers are
implemented in [`web/system.ts`](../web/system.ts) and covered by
[`tests/simulator-parity-wave7.test.mjs`](../tests/simulator-parity-wave7.test.mjs)
and [`tests/simulator-parity-wave8.test.mjs`](../tests/simulator-parity-wave8.test.mjs).

## Dynamic Island and Live Activities

iOS devices whose profile uses the Dynamic Island shell (for example iPhone
14 Pro, iPhone 16 Pro Max, iPhone 18 Pro Max and iPhone Air) show the
interactive **Dynamic Island** at the top of the screen. Unsupported iPhones
(like iPhone SE), Android devices and landscape orientation hide it.

- **Compact state:** an idle pill or a Live Activity pill with a leading icon
  and a trailing badge/tag (`ALERT`, `TIMER`, `AUDIO`, `REC`, `LIVE`, or a
  custom badge such as a recording time). Click the pill to expand.
- **Expanded state:** shows the icon, app/title (or `Web Sim` when idle),
  subtitle, tag and **Open** / **Dismiss** (or **Close** / **Stop**) buttons.
  Clicking outside the island, pressing `Esc` or clicking the pill collapses
  it.
- **Open / Dismiss:** for a notification activity, **Open** opens that
  notification and the app; **Dismiss** clears the activity. Timer activities
  open the clock screen; recording activities show **Stop** and stop the
  screen recording; audio/timer/live activity callbacks can define their own
  `onOpen`/`onDismiss`. Idle **Open** opens notifications.
- **Live Activity kinds:** notifications (`ALERT`), timer/stopwatch (`TIMER`),
  audio (`AUDIO`), screen recording (`REC` with timestamp) and generic live
  activities (`LIVE`). Incoming notification banners, recordings, audio and
  timers update the pill; clearing the activity returns it to idle compact.
- Reduce Motion disables motion styling (`data-reduced-motion="true"`), and
  the island remains keyboard-accessible through its button labels
  (`Expand Dynamic Island` / `Collapse Dynamic Island`).

The `DynamicIsland` implementation is in [`web/system.ts`](../web/system.ts)
and tested in [`tests/simulator-parity-wave6.test.mjs`](../tests/simulator-parity-wave6.test.mjs).

## Control Center (iOS) and Quick Settings (Android)

Open the simulated system control surface from the notification/control swipe
or with `system quick` (`--screen quick` in the CLI, `sim_system` over MCP).
iOS titles it **Control Center**; Android titles it **Quick Settings**. The
same device settings are available through Device settings, `configure`, and
the CLI/MCP.

| Tile | Tap behavior |
| --- | --- |
| **Airplane Mode** | Toggles `airplane`; shows the airplane glyph and disables connectivity. |
| **Wi-Fi** | Toggles `wifi`. |
| **Dark Mode** | Toggles dark appearance (`dark` and `appearance`). |
| **Low Power Mode** | Toggles `lowPower`; the battery icon/tile uses amber (`#f5b800`). |
| **Silent Mode / Ringer On** | Toggles `quiet` (mute/silent state). |
| **Orientation** | Toggles portrait/landscape and redraws the device; shows the current orientation label. |
| **Network** | Cycles network profile `normal → 3g → offline → normal`, setting `online` false for offline and true otherwise; label shows Normal, 3G or Offline. |
| **Screen Recording** | Starts/stops screen recording with a red pulsing tile (450 ms live redraw tick, `Recording` label). |
| **All settings** | Opens the Device settings page, including Low Power Mode and advanced controls. |

The same toggles are scriptable:

```sh
node agent/cli.mjs configure '{"airplane":false,"wifi":true,"networkProfile":"normal"}'
node agent/cli.mjs system quick
```

Control Center/Quick Settings live in [`web/system.ts`](../web/system.ts) and
are tested by [`tests/simulator-parity-wave7.test.mjs`](../tests/simulator-parity-wave7.test.mjs).
