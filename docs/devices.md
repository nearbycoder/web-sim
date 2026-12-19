# Device profiles

Choose **All devices** or press **D**. Search by model, manufacturer or a screen resolution such as `2448 × 1848`. **Foldables** follows the active app’s platform. Go Home to see both operating systems. Press **U** to switch panels and **O** to rotate. The toolbar’s sun or moon changes the simulator and the active app’s interface style. The device settings screen and `configure` use the same preference. Apps can still choose explicit colors.

## Samsung book-style devices

The natural render dimensions below are width × height in pixels. Android logical density is the OS scale setting. Layout width in dp is the pixel width divided by density/160 and rounded to the nearest whole dp.

| Model | Cover pixels | Main pixels | Cover / main density (dpi) | Measurement |
| --- | --- | --- | --- | --- |
| Galaxy Z Fold8 Ultra | 1080 × 2520 | 2256 × 2504 | 480 / 480 | [WindowInsets](https://windowinsets.info/data/galaxy-z-fold8-ultra.json) |
| Galaxy Z Fold8 | 1248 × 1972 | 2448 × 1848 | 420 / 420 | [WindowInsets](https://windowinsets.info/data/galaxy-z-fold8.json) |
| Galaxy Z TriFold | 1080 × 2520 | 2160 × 1584 | 420 / 320 | [WindowInsets](https://windowinsets.info/data/galaxy-z-trifold.json) |
| Galaxy Z Fold7 | 1080 × 2520 | 1968 × 2184 | 420 / 420 | [WindowInsets](https://windowinsets.info/data/galaxy-z-fold7.json) |
| Galaxy Z Fold6 | 968 × 2376 | 1856 × 2160 | 420 / 420 | [WindowInsets](https://windowinsets.info/data/galaxy-z-fold6.json) |

Samsung publishes the panel sizes in its [Fold8 and Fold8 Ultra announcement](https://news.samsung.com/global/samsung-galaxy-z-fold8-ultra-fold8-and-flip8foldables-perfected-for-every-way-of-living), [Fold7 and Fold6 comparison](https://www.samsung.com/uk/support/mobile-devices/galaxy-z-fold7-vs-galaxy-z-fold6-comparison/) and [TriFold display guide](https://www.samsung.com/us/support/answer/ANS10010265/). The linked WindowInsets captures supply the runtime density, rounded corners, system bar and gesture measurements for gesture navigation. Web Sim uses the captured natural orientation for each screen. The main displays on Fold8 and TriFold start in landscape.

`status` distinguishes panel pixels, requested render size, framebuffer size, layout points and app insets. On the ten measured Samsung screens, `measuredInsetsPx` gives unrounded status and navigation bar heights, cutout bounds and gesture regions in pixels. On a TriFold main display, for example, the navigation bar occupies 30 pixels and the bottom gesture region extends 84 pixels. Touch dispatch uses the latter. Rotation swaps dimensions and uses an estimated system bar and edge policy. Web Sim omits the measurement field in that case. Density and bar settings may vary with OS release and display zoom.

The two TriFold creases illustrate the fully extended screen. The fold control selects between the main and cover displays. One UI, multiple independent hinge angles, intermediate panel layouts and physical sensing are outside this model.

## Drive a display

With one simulator tab open and the optional Thumb Potato source build installed, run the following commands. Pass `--session ID` if multiple tabs are connected.

```sh
npm run sim -- devices 'Samsung Fold 8'
npm run sim -- launch thumb galaxy-z-trifold --fold open
npm run sim -- wait --runtime compose
npm run sim -- status
npm run sim -- configure '{"dark":true}'
npm run sim -- fold closed
npm run sim -- rotate
npm run sim -- inspect
```

The catalog lives in [Oil device profiles](../oil/device/profiles.oil). [Metrics](../oil/device/metrics.oil) and [measured panel edges](../oil/device/panel.oil) drive both the browser and local automation. The [display regressions](../tests/samsung.test.mjs) check dimensions, logical sizes, platform filters, gesture boundaries and appearance restoration.

