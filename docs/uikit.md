# Running a UIKit development IPA

Tally is a small, original Objective-C app that uses a programmatic window, a view controller, labels, two buttons and `NSUserDefaults`. Its controller computes the layout in device points and handles the taps. Its only inputs are standard iOS APIs.

## Build and run

Install the project dependencies and make sure `clang` with the Apple ARM64 target and `ld64.lld` are on your path. From the project root, run these commands.

```sh
node scripts/build-uikit.mjs
npm run ipa -- .work/Tally.ipa
npm run dev
```

If a simulator is already running the current build, refresh its app library after importing. Alternatively, drop the generated IPA into the browser's installer. Select an iPhone or iPad, launch **Tally** and tap **＋ Add one** twice. The count should read **2**. Change the display or orientation, then return to the app. Tap **Reset** to clear the counter.

The build script compiles [Tally.m](../examples/uikit/Tally.m) with ARC using a [small set of declarations](../examples/uikit/Declarations.h). It links an iOS ARM64 executable with chained fixups, dynamic symbol lookup and an ad-hoc code signature, then packages the executable, icon and property list in an IPA. It requires no Apple SDK or signing credentials. This archive targets the local runtime. Installing on an actual iOS device requires a normal SDK build and provisioning. The source imports UIKit directly when an SDK is available.

## What runs

The iOS loader preserves the archive and executable bytes. Oil links a separate memory image. The ARM64 CPU in WebAssembly executes the app's entry point, delegate, controller, layout calculations and target/action methods. The [UIKit adapter](../runtime/ios/uikit.mjs) and [Oil UIKit modules](../oil/uiview) read Objective-C class and method metadata and supply the supported system selectors. The [canvas renderer](../web/ios-uikit.ts) uses the resulting frame rectangles and layer styles for drawing and hit testing. Accessibility labels and button titles identify controls for the existing inspection and input APIs.

The UIKit subset covers a programmatic application delegate, a key window and root controller, `UINavigationController` (including `prefersLargeTitles` collapsing titles), `UITabBarController` (including `UITabBarItem` badges), `UIAlertController` (with actions and text fields), `UICollectionView` (multi-column flow grid, horizontal scrolling, cell selection, and `reloadData`), `UITableView` (including editing delete/reorder controls), manual frame layout and Auto Layout constraints, `UIScrollView` interactive scrolling, `UIStackView` (including custom spacing and margin-relative arrangement), `UILabel`, `UIButton`, `UITextField`, `UITextView`, `UISearchBar`, `UIDatePicker`, `UIPickerView`, `UISwitch`, `UISegmentedControl`, `UISlider`, `UIStepper`, `UIPageControl`, `UINavigationBar`, `UITabBar`, `UIVisualEffectView` with `UIBlurEffect`, `UIActivityViewController` Share Sheet presentation, `UIColorWell` and `UIColorPickerViewController`, `UIContextMenuInteraction` with `UIMenu`/`UIAction`, `UIView.drawRect:`, `UITapGestureRecognizer`, `UIPinchGestureRecognizer` and `UIRotationGestureRecognizer` multi-touch delivery, `UIView.animateWithDuration:` (including delay and spring variants), `CALayer` with `CAGradientLayer`, `CAShapeLayer`, and `CATextLayer`, common colors and fonts, and touch-up-inside or primary actions. It uses the same guest preferences as the rest of the iOS runtime. Nibs, storyboards, scene-delegate startup and unimplemented system controls still require additional adapters. Encrypted executables are unsupported.

### Table views, editors and controls

`UITableView` lays out several sections with text or custom header and footer views, per-row heights and the `Value1`, `Value2` and `Subtitle` cell styles with their accessories. A horizontal drag reveals leading or trailing `UISwipeActionsConfiguration` actions, or the delete button of an editable row. A full swipe runs the first action when the configuration allows it. A pull from the top fires `UIRefreshControl`. `UISwitch`, `UIActivityIndicatorView`, `UIProgressView` and `UIToolbar` draw their state and dispatch their actions. The [table tests](../tests/ios-uikit-table-wave7.test.mjs) drive a compiled ARM64 app through the browser session and worker.

In editing mode, `UITableView` draws the red minus control on rows allowed by `canEditRowAtIndexPath:`, reveals a confirmation delete action using `titleForDeleteConfirmationButtonForRowAtIndexPath:` when supplied, and commits through `tableView:commitEditingStyle:forRowAtIndexPath:`. Rows allowed by `canMoveRowAtIndexPath:` draw a reorder handle (`≡`); dragging it dispatches `tableView:moveRowAtIndexPath:toIndexPath:`.

Wave 8 also adds:

- **`UITextView`:** multiline text editing with `text`/`attributedText`, `placeholder`, `editable`, `selectable`, `textColor`/`font`, vertical scroll offset and `UITextViewDelegate` begin/change/end callbacks.
- **`UIPickerView`:** multi-component wheels with `numberOfComponentsInPickerView:`, `pickerView:numberOfRowsInComponent:`, `titleForRow:forComponent:`, `selectRow:inComponent:animated:`, `selectedRowInComponent:`, reload methods, wheel drag, and `didSelectRow:inComponent:` delegate callbacks.
- **`UIContextMenuInteraction`:** long-press context menus built from `UIMenu` and `UIAction`, including destructive roles and action handler invocation.
- **`UIColorWell` / `UIColorPickerViewController`:** color-well control and presented picker with 12 preset swatches, three RGB sliders, delegate callbacks (`colorPickerViewControllerDidSelectColor:`) and close handling.
- **`UINavigationBar.prefersLargeTitles`:** draws a 34pt bold title that collapses to a 17pt inline title as the content scrolls and restores at the top.
- **`UIStackView` custom spacing and margins:** `setCustomSpacing:afterView:`, `customSpacingAfterView:`, `isLayoutMarginsRelativeArrangement` and `layoutMargins` for horizontal/vertical stacks.
- **`UITabBarItem` badges:** `badgeValue` and `badgeColor` paint a rounded pill with badge text and update live after the item is attached.
- **RTL mirroring:** setting `semanticContentAttribute` (or inheriting the effective layout direction) mirrors horizontal stack order, custom spacing, table-cell text/accessories and navigation-bar left/right items; `effectiveUserInterfaceLayoutDirection` reports the resolved direction.

The [UIKit Wave 8 tests](../tests/ios-uikit-wave8.test.mjs) cover table editing, RTL, text view, picker, context menu, color well/picker, large titles and tab badges. `UIKit` baseline screens remain left to right unless a view, navigation bar or locale direction asks for RTL.

## Verify

```sh
node --test tests/uikit.test.mjs
```

With the compiler tools installed, the test builds a fresh IPA in a temporary directory and loads it through the same runtime as the browser worker. It checks the ad-hoc signature flag, executes both button actions, checks the guest's frames across every iOS display and orientation, and restores saved preferences in a fresh CPU. It compares the archive and executable digests again after execution. Canvas primitives are replaced with recording functions in this Node test. Run the app in the browser to check actual font and pixel rendering.
