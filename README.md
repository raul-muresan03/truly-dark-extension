# Truly Dark Extension

Lightweight, zero-flashbang true OLED dark mode (`#000000`) extension for Firefox (Manifest V3, Firefox 140+).

## Why This Exists

Existing dark mode extensions (including Dark Reader) frequently suffer from three problems:
1. **White flashbang on load and refresh**: they read `browser.storage` asynchronously in a content script before applying styles, so Firefox paints a white frame first.
2. **Browser slowdown**: parsing `document.styleSheets` in JavaScript, fetching cross-origin CSS, and running unthrottled `MutationObserver` loops burn CPU and RAM on modern SPAs.
3. **Broken websites**: naive `filter: invert(1)` breaks `position: fixed`, corrupts media/canvas/maps, and inverts websites that are already dark.

## Architecture Summary

- **Zero runtime dependencies, zero bundler**: plain JavaScript + CSS + Node built-in test runner (`node --test`).
- **Zero-flashbang pipeline**:
  1. Sets `browser.browserSettings.overrideContentColorScheme` to `"dark"` so Firefox paints a dark canvas before the first HTML byte and serves native dark mode where supported.
  2. Registers `prepaint.css` + `smart-dark.css` via `browser.scripting.registerContentScripts` with `runAt: "document_start"`, `cssOrigin: "user"`, `persistAcrossSessions: true`, and dynamic `excludeMatches`.
  3. Synchronous `document_start` paint shield (`data-td-shield="1"`, 150ms hard fail-safe) hides raw white containers while the viewport scanner runs, so no white pixel paints before dark styling applies.
- **Native-dark detection without flash**: synchronous single-turn `data-td-probe="1"` check using `getComputedStyle` (impossible for the browser to paint mid-turn). Confirmed native-dark hosts are added to `excludeMatches` so future loads have zero overhead.
- **Smart non-destructive styling**: rewrites only bright, low-saturation backgrounds to `#000000` / elevated dark surfaces; preserves saturated brand buttons, status alerts, images, videos, canvas, and `position: fixed`.
- **1-click per-site escape hatch**: popup switches any hostname between `Auto (Smart)`, `Force Smart`, `Invert Fallback`, and `Off`.

## Honest Platform Limitations

Firefox WebExtensions cannot run on privileged Mozilla pages (`about:*`, `addons.mozilla.org`, `moz-extension://*`). If Firefox UI itself is set to a Light theme, `about:blank` before navigation can still appear light; use Firefox's built-in Dark theme for complete consistency. Closed Shadow DOM trees and raw text rendered inside `<canvas>` are out of scope for v1 (use per-site `Invert Fallback` for canvas-heavy document viewers).

## Executing the Plan

Read [AGENTS.md](./AGENTS.md) first, then follow [docs/PLAN.md](./docs/PLAN.md) milestone by milestone (`M0` through `M7`).
