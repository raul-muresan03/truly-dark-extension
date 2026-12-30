# AGENTS.md

Execution manual for any agent or developer implementing `truly-dark-extension`.
Follow every rule below literally. Do not improvise architecture, dependencies, or tooling.

## 1. Project Constraints

- **Target platform**: Mozilla Firefox Desktop 140+ (Manifest V3).
- **Zero runtime dependencies**: Do not install React, Tailwind, Webpack, Vite, TypeScript, Rollup, PostCSS, or any npm runtime package.
- **Zero build step**: Every file under `src/` and `manifest.json` must load directly in Firefox via `about:debugging` -> "Load Temporary Add-on".
- **Test runner**: Node.js built-in test runner (`node --test`) and `node:assert/strict` only. No Jest, Vitest, Mocha, or jsdom.
- **Module compatibility rule**:
  - Content scripts in Firefox MV3 run as classic scripts, NOT ES modules.
  - NEVER write `import` or `export` keywords inside `src/shared/*.js`, `src/content/*.js`, `src/background/*.js`, or `src/popup/*.js`.
  - Every file in `src/shared/` MUST expose its exports using this exact dual pattern so both Firefox (classic script global) and Node (`require()`) can load it:
    ```js
    (function (root) {
      "use strict";
      // ... definitions ...
      const api = { /* exported functions/constants */ };
      if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
      } else {
        root.TrulyDark = Object.assign(root.TrulyDark || {}, api);
      }
    })(typeof globalThis !== "undefined" ? globalThis : self);
    ```

## 2. Non-Negotiable Invariants (Zero-Flashbang & Performance)

Breaking any invariant below invalidates the milestone.

1. **NEVER read `browser.storage` before applying dark styles in a content script.**
   - Site exclusions (`off`, `native-dark`) and mode routing (`smart` vs `invert`) MUST be encoded in `browser.scripting.registerContentScripts` (`matches` / `excludeMatches`) by the background script.
   - By the time a tab loads or refreshes, Gecko injects the right CSS at `document_start` in C++ with zero async wait.
2. **ALWAYS set `cssOrigin: "user"` and `runAt: "document_start"`** on registered content scripts so `!important` rules override inline author styles (e.g., `style="background: white !important"`) before first paint.
3. **ALWAYS keep `browser.browserSettings.overrideContentColorScheme` set to `"dark"`** when `globalEnabled === true`, and restore via `.clear({})` when `globalEnabled === false`.
4. **ALWAYS enforce a 150ms hard fail-safe timeout on the paint shield (`data-td-shield="1"`).** No slow or broken website may stay hidden (`opacity: 0`) longer than 150ms.
5. **NEVER probe native dark styles asynchronously.** Setting `data-td-probe="1"`, reading `getComputedStyle`, and deleting `data-td-probe` MUST happen inside one synchronous JavaScript turn so the browser cannot paint between them.
6. **NEVER use `filter: invert(...)` in default Smart Mode.** `filter` on `html`/`body` breaks `position: fixed` and ruins images, videos, maps, and already-dark websites. `invert-fallback.css` is opt-in per hostname only, and MUST NOT be paired with `prepaint.css` (inverting `#000000` turns it white).
7. **NEVER parse `document.styleSheets`, NEVER fetch remote CSS, and NEVER run an unthrottled `MutationObserver` on `attributes: true`.** Only observe `childList: true, subtree: true`, deduplicate nodes with a `WeakSet`, and process batches capped at 150 nodes per `requestAnimationFrame` / `requestIdleCallback`.
8. **NEVER cache `native-dark` from an `<iframe>`** (`window !== window.top`). Only top-level frames may emit `CACHE_NATIVE_DARK`.

## 3. Mandatory Engineering Workflow

1. **Read `docs/PLAN.md`** and execute milestones strictly in order: `M0` -> `M1` -> `M2` -> `M3` -> `M4` -> `M5` -> `M6` -> `M7`. Do not skip milestones or merge multiple milestones into one commit.
2. **One branch per milestone**: Create the exact branch specified in the milestone from the latest integrated branch. Never commit directly to `main`. Keep branches after merge; never delete branches unless the user explicitly asks.
3. **Tests first (TDD)**:
   - Write the milestone's unit tests FIRST.
   - Run `npm test` and confirm the new tests FAIL for the expected reason (missing module/function or assertion mismatch).
   - Implement the smallest code that makes all tests pass.
   - Re-run `npm test` and confirm 100% pass with zero warnings.
   - If a test expectation must change after implementation, explain why in the commit/PR notes instead of silently altering assertions.
4. **Conventional Commits**: Use the exact commit message pattern specified in each milestone (`chore:`, `feat:`, `fix:`, `test:`, `docs:`).
5. **Keep code minimal**: Do not add settings, color pickers, contrast sliders, sync storage, or analytics that are not in `docs/PLAN.md`.
6. **English only for committed Markdown**: `README.md`, `AGENTS.md`, `docs/*.md`, code comments, and commit messages must be written in English.

## 4. Verification Commands

Run these before every commit:

```bash
npm test
```

For manual Firefox verification (M5, M6, M7):

```bash
npm run fixtures
```

Then load `manifest.json` in Firefox at `about:debugging#/runtime/this-firefox` -> "Load Temporary Add-on..." and test against `http://127.0.0.1:4173/`.
