# Implementation Plan: Truly Dark Extension for Firefox

This plan is designed to be executed step by step by any coding agent without guessing architecture, contracts, file paths, CSS selectors, or test cases.

Read [AGENTS.md](../AGENTS.md) before starting `M0`.

---

## 1. Architecture Overview & Zero-Flashbang Timeline

### Why Flashbang Happens on Other Extensions
1. The browser paints a white initial viewport before the first HTML byte arrives.
2. Extensions run a JS content script that calls `await browser.storage.local.get(...)` before injecting CSS. During those 15-80ms, Firefox paints the unstyled white page.
3. Even with a black `<html>` background, SPA frameworks render a full-screen white `<div class="bg-white">` before JS dark engines finish parsing stylesheets.

### How Truly Dark Eliminates Flashbang (Millisecond Timeline)

| Time | Mechanism | Visual Output |
| :--- | :--- | :--- |
| `T = -50ms..0ms` (click / F5 refresh) | `browser.browserSettings.overrideContentColorScheme.set({ value: "dark" })` | Firefox initial navigation canvas is dark, and `prefers-color-scheme: dark` is active before byte 0. |
| `T = 0ms` (`document_start`, C++ Gecko) | `browser.scripting.registerContentScripts` injects `prepaint.css` + `smart-dark.css` with `cssOrigin: "user"`, `runAt: "document_start"`, `persistAcrossSessions: true`. No `storage.get()` on page load. | `html` and `body` are `#000000` before first paint. Hosts marked `off` or cached `native-dark` are in `excludeMatches`, so zero scripts run on them. |
| `T = 0ms` (`document_start`, sync JS) | `boot.js` synchronously sets `document.documentElement.dataset.tdShield = "1"` and arms a **150ms hard fail-safe timer**. | `prepaint.css` sets `body { opacity: 0 !important }` while `html` remains `#000000`. Full-screen white `<div>` elements cannot flash white. |
| `T = 10..40ms` (`DOMContentLoaded` or first body ready) | `scanner.js` runs **synchronous single-turn probe**: sets `data-td-probe="1"`, reads `getComputedStyle(html/body)`, deletes `data-td-probe`. Browser cannot paint mid-turn. | Still `#000000`. Zero flash possible. |
| `T = 10..40ms` (branch A: native dark detected) | `scanner.js` sets `data-td-disabled="1"`, releases shield, notifies background `CACHE_NATIVE_DARK`. | Native dark site appears smoothly from black. Future loads/refreshes skip all extension scripts via `excludeMatches`. |
| `T = 10..40ms` (branch B: light site) | `scanner.js` scans elements intersecting the viewport (strict 25ms CPU budget), tags bright neutral surfaces with `data-td-surface`, dark text with `data-td-text`, bright borders with `data-td-border`, dark small icons with `data-td-svg`, then releases shield. | Page reveals directly in True Dark (`#000000`). Zero white pixels ever painted. |
| `T > 40ms` (scroll / SPA mutations) | Throttled `MutationObserver` (`childList: true, subtree: true` only) + `WeakSet` deduplication processes max 150 new nodes per frame via `requestAnimationFrame` / `requestIdleCallback`. | 0% idle CPU, no infinite attribute-mutation loops, instant dark styling on dynamically loaded DOM. |
| `T = 150ms` (worst-case slow network) | Hard fail-safe in `boot.js` deletes `data-td-shield` regardless of load state. | Page is never stuck invisible on slow streaming responses. |

---

## 2. Final Directory Structure

Every file in the finished repository:

```text
truly-dark-extension/
├── AGENTS.md
├── README.md
├── .gitignore
├── package.json
├── manifest.json
├── docs/
│   └── PLAN.md
├── icons/
│   └── icon.svg
├── src/
│   ├── shared/
│   │   ├── constants.js
│   │   ├── state.js
│   │   └── color.js
│   ├── background/
│   │   ├── script-sync.js
│   │   └── index.js
│   ├── content/
│   │   ├── prepaint.css
│   │   ├── smart-dark.css
│   │   ├── invert-fallback.css
│   │   ├── boot.js
│   │   ├── scanner.js
│   │   └── invert-boot.js
│   └── popup/
│       ├── popup.html
│       ├── popup.css
│       └── popup.js
└── tests/
    ├── unit/
    │   ├── manifest.test.js
    │   ├── state.test.js
    │   ├── color.test.js
    │   ├── script-sync.test.js
    │   └── scanner-logic.test.js
    └── fixtures/
        ├── server.js
        ├── index.html
        ├── white-page.html
        ├── heavy-inline-white.html
        ├── native-dark.html
        ├── dark-hardcoded.html
        ├── fixed-navbar-and-media.html
        └── svg-and-forms.html
```

---

## 3. Shared Data Contracts (Exact Schemas)

### 3.1 `browser.storage.local` Schema

Single root key `"tdState"`:

```json
{
  "tdState": {
    "version": 1,
    "globalEnabled": true,
    "siteModes": {
      "example.com": "off",
      "legacy-docs.org": "invert",
      "github.com": "smart"
    },
    "nativeDarkCache": {
      "reddit.com": true,
      "youtube.com": true
    }
  }
}
```

Rules for `siteModes` values (enum `SITE_MODES`):
- `"auto"` (default, **omitted** from `siteModes` map to keep storage small): runs Smart Mode unless hostname is in `nativeDarkCache`.
- `"smart"`: forces Smart Mode even if site is in `nativeDarkCache` (useful for turning dark-gray `#1f1f1f` sites into true OLED `#000000`).
- `"invert"`: runs Invert Fallback CSS (`invert-fallback.css`) for canvas/diagram-heavy pages.
- `"off"`: disables extension completely on this hostname via `excludeMatches`.

Rules for `nativeDarkCache`:
- Keys are normalized lowercase hostnames (e.g., `"github.com"`, no port, no protocol, no trailing dot).
- Cap cache at `500` entries (if adding a new entry exceeds 500, drop the oldest key via `Object.keys(cache)[0]`).

### 3.2 `browser.runtime.sendMessage` Contract

All messages are plain objects with a `type` string. Background always returns a JSON-serializable response object `{ ok: true, ... }` or `{ ok: false, error: "..." }`.

1. **`GET_POPUP_STATE`** (Popup -> Background)
   - Request: `{ type: "GET_POPUP_STATE", hostname: "example.com" | null }`
   - Response:
     ```json
     {
       "ok": true,
       "globalEnabled": true,
       "hostname": "example.com",
       "mode": "auto",
       "isCachedNativeDark": false,
       "effectiveStatus": "smart"
     }
     ```
     Where `effectiveStatus` is one of: `"disabled-global"`, `"unsupported-url"`, `"off"`, `"native-dark"`, `"smart"`, `"invert"`.

2. **`SET_GLOBAL_ENABLED`** (Popup -> Background)
   - Request: `{ type: "SET_GLOBAL_ENABLED", enabled: true | false, tabId: 123 | null }`
   - Response: `{ ok: true, globalEnabled: true | false }`

3. **`SET_SITE_MODE`** (Popup -> Background)
   - Request: `{ type: "SET_SITE_MODE", hostname: "example.com", mode: "auto" | "smart" | "invert" | "off", tabId: 123 | null }`
   - Response: `{ ok: true, hostname: "example.com", mode: "off" }`

4. **`CACHE_NATIVE_DARK`** (Content Script top-frame -> Background)
   - Request: `{ type: "CACHE_NATIVE_DARK", hostname: "github.com" }`
   - Response: `{ ok: true, cached: true | false }` (`false` if user explicitly forced `"smart"` or `"invert"` on that hostname).

5. **`CLEAR_NATIVE_CACHE`** (Popup -> Background)
   - Request: `{ type: "CLEAR_NATIVE_CACHE", hostname: "github.com" | null, tabId: 123 | null }`
   - If `hostname` is provided, clears only that hostname from `nativeDarkCache`. If `null`, clears the entire `nativeDarkCache`.
   - Response: `{ ok: true }`

6. **`TD_DISABLE_LIVE`** (Background -> Content Script via `browser.tabs.sendMessage`)
   - Request: `{ type: "TD_DISABLE_LIVE" }`
   - Content script sets `document.documentElement.dataset.tdDisabled = "1"` and removes `data-td-shield`, disconnects its `MutationObserver`, and replies `{ ok: true }`.

### 3.3 True Dark OLED Color Palette Tokens

| Token | Hex | Purpose |
| :--- | :--- | :--- |
| `--td-bg-base` | `#000000` | Root document and full-page white backgrounds |
| `--td-bg-surface` | `#0d0d0d` | Secondary containers, cards, navbars, sidebars |
| `--td-bg-elevated` | `#161616` | Inputs, buttons, table headers, modals, code blocks |
| `--td-border` | `#262626` | Subtle borders replacing harsh white/black borders |
| `--td-text-primary` | `#e6e6e6` | Body text (high contrast, less halation than `#ffffff` on OLED) |
| `--td-text-muted` | `#a3a3a3` | Secondary/caption text |
| `--td-link` | `#6aa9ff` | Unvisited links |
| `--td-link-visited` | `#b18cff` | Visited links |

---

## 4. Milestones (`M0` through `M7`)

Execute each milestone in order. Never begin a milestone until the previous milestone's verification gate passes cleanly.

---

### Milestone M0: Project Scaffold, `manifest.json`, Icon, and Test Runner

- **Branch**: `chore/scaffold-manifest`
- **Goal**: Establish `package.json`, valid Firefox 140+ MV3 `manifest.json`, SVG icon, and `src/shared/constants.js`, verified by an automated manifest test.

#### Files to Create
1. `package.json`
2. `manifest.json`
3. `icons/icon.svg`
4. `src/shared/constants.js`
5. `tests/unit/manifest.test.js`

#### Step 1: Write Test First (`tests/unit/manifest.test.js`)
Write tests asserting:
- `manifest.json` parses as valid JSON.
- `manifest_version === 3`.
- `browser_specific_settings.gecko.id` is `"truly-dark@raul-muresan03.github.io"`.
- `browser_specific_settings.gecko.strict_min_version` is `"140.0"`.
- `browser_specific_settings.gecko.data_collection_permissions.required` deep-equals `["none"]`.
- `permissions` includes `"storage"`, `"scripting"`, `"tabs"`, `"browserSettings"`.
- `host_permissions` includes `"http://*/*"` and `"https://*/*"`.
- `background.scripts` equals `["src/shared/constants.js", "src/shared/state.js", "src/background/script-sync.js", "src/background/index.js"]`.
- `content_scripts` is NOT statically declared in `manifest.json` (dynamic registration via `browser.scripting` owns exclusions).
- `action.default_popup` equals `"src/popup/popup.html"`.
- `icons["48"]` and `icons["96"]` point to `"icons/icon.svg"` and that file exists on disk.

Run `node --test tests/unit/manifest.test.js` and confirm it FAILS because `manifest.json` does not exist yet.

#### Step 2: Implement Files

1. `package.json`:
```json
{
  "name": "truly-dark-extension",
  "version": "0.1.0",
  "private": true,
  "description": "Lightweight, zero-flashbang true OLED dark mode extension for Firefox",
  "scripts": {
    "test": "node --test tests/unit/*.test.js",
    "fixtures": "node tests/fixtures/server.js"
  },
  "engines": {
    "node": ">=20.0.0"
  }
}
```

2. `manifest.json`:
```json
{
  "manifest_version": 3,
  "name": "Truly Dark",
  "version": "0.1.0",
  "description": "Lightweight, zero-flashbang true OLED dark mode for Firefox.",
  "icons": {
    "48": "icons/icon.svg",
    "96": "icons/icon.svg"
  },
  "permissions": [
    "storage",
    "scripting",
    "tabs",
    "browserSettings"
  ],
  "host_permissions": [
    "http://*/*",
    "https://*/*"
  ],
  "background": {
    "scripts": [
      "src/shared/constants.js",
      "src/shared/state.js",
      "src/background/script-sync.js",
      "src/background/index.js"
    ]
  },
  "action": {
    "default_title": "Truly Dark",
    "default_icon": "icons/icon.svg",
    "default_popup": "src/popup/popup.html"
  },
  "browser_specific_settings": {
    "gecko": {
      "id": "truly-dark@raul-muresan03.github.io",
      "strict_min_version": "140.0",
      "data_collection_permissions": {
        "required": ["none"]
      }
    }
  }
}
```

3. `icons/icon.svg`:
Create a clean minimal 64x64 SVG: pure black circle `#000000` with thin `#333333` stroke and a crisp crescent moon in `#e6e6e6`.

4. `src/shared/constants.js`:
Using the dual export pattern from `AGENTS.md`, export:
- `STORAGE_KEY = "tdState"`
- `STATE_VERSION = 1`
- `MAX_NATIVE_CACHE_ENTRIES = 500`
- `SHIELD_TIMEOUT_MS = 150`
- `SCAN_BUDGET_MS = 25`
- `MUTATION_BATCH_SIZE = 150`
- `SITE_MODES = Object.freeze({ AUTO: "auto", SMART: "smart", INVERT: "invert", OFF: "off" })`
- `SCRIPT_IDS = Object.freeze({ SMART: "td-smart", INVERT: "td-invert" })`
- `MESSAGE_TYPES = Object.freeze({ GET_POPUP_STATE: "GET_POPUP_STATE", SET_GLOBAL_ENABLED: "SET_GLOBAL_ENABLED", SET_SITE_MODE: "SET_SITE_MODE", CACHE_NATIVE_DARK: "CACHE_NATIVE_DARK", CLEAR_NATIVE_CACHE: "CLEAR_NATIVE_CACHE", TD_DISABLE_LIVE: "TD_DISABLE_LIVE" })`

#### Step 3: Verification Gate
```bash
npm test
```
Expected: all assertions in `tests/unit/manifest.test.js` pass.

#### Step 4: Commit
```bash
git add package.json manifest.json icons/icon.svg src/shared/constants.js tests/unit/manifest.test.js
git commit -m "chore: scaffold Firefox MV3 manifest, constants, and test runner"
```

---

### Milestone M1: Pure State & Match-Pattern Planner (`src/shared/state.js`)

- **Branch**: `feat/state-and-script-planner`
- **Goal**: Implement 100% pure, deterministic state normalization, hostname validation, match-pattern generation, and `registerContentScripts` plan building.

#### Files to Create
1. `tests/unit/state.test.js`
2. `src/shared/state.js`

#### Exact Function Signatures in `src/shared/state.js`

1. `createDefaultState()`
   - Returns `{ version: 1, globalEnabled: true, siteModes: {}, nativeDarkCache: {} }`.
2. `normalizeHostname(input)`
   - Accepts a URL string (e.g., `"https://Sub.Example.COM:8080/path"`) OR a raw hostname string (e.g., `"Example.COM."`).
   - Returns lowercase hostname without trailing dot, or `null` if invalid or non-http(s) URL (e.g., `"about:blank"`, `"moz-extension://..."`, `"file:///..."`, `""`, `"not a host"`, IPv6 brackets without valid match pattern).
   - Valid hostnames must match `/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/` OR valid IPv4 `127.0.0.1` OR `localhost`.
3. `hostnameToMatchPattern(hostname)`
   - Normalizes hostname first; returns `"*://" + normalized + "/*"` or `null` if invalid.
4. `sanitizeState(raw)`
   - Safely normalizes corrupted/partial storage objects into a valid state object. Drops invalid hostnames and invalid mode strings.
5. `setSiteMode(state, hostname, mode)`
   - Returns a new state object (immutable update).
   - Validates `hostname` and `mode`. If `mode === "auto"`, deletes `hostname` from `siteModes`. Otherwise sets `siteModes[hostname] = mode`.
   - If `mode === "smart"` or `mode === "invert"`, keeps `nativeDarkCache` untouched (explicit `siteModes` always takes precedence over `nativeDarkCache`).
6. `cacheNativeDark(state, hostname)`
   - Returns `{ state: nextState, cached: boolean }`.
   - If `state.siteModes[normalized]` is `"smart"`, `"invert"`, or `"off"`, returns `{ state, cached: false }` (user override wins).
   - If already cached, returns `{ state, cached: false }` (prevents redundant script re-registration).
   - Otherwise adds `normalized: true` and enforces `MAX_NATIVE_CACHE_ENTRIES = 500` by dropping oldest keys. Returns `{ state: nextState, cached: true }`.
7. `clearNativeCache(state, hostname)`
   - If `hostname` is `null` or `undefined`, returns state with `nativeDarkCache: {}`.
   - Otherwise removes only that normalized hostname from `nativeDarkCache`.
8. `getEffectiveStatus(state, hostname)`
   - If `!state.globalEnabled`, returns `"disabled-global"`.
   - If `!normalizeHostname(hostname)`, returns `"unsupported-url"`.
   - If `siteModes[host] === "off"`, returns `"off"`.
   - If `siteModes[host] === "invert"`, returns `"invert"`.
   - If `siteModes[host] === "smart"`, returns `"smart"`.
   - If `nativeDarkCache[host] === true`, returns `"native-dark"`.
   - Otherwise returns `"smart"`.
9. `buildScriptPlan(state)`
   - Pure function returning `{ colorSchemeValue: "dark" | null, scripts: Array<RegisteredContentScriptSpec> }`.
   - When `state.globalEnabled === false`: returns `{ colorSchemeValue: null, scripts: [] }`.
   - When `state.globalEnabled === true`:
     - `colorSchemeValue: "dark"`.
     - Collects `offHosts`: keys where `siteModes[h] === "off"`.
     - Collects `invertHosts`: keys where `siteModes[h] === "invert"`.
     - Collects `nativeDarkHosts`: keys in `nativeDarkCache` where `siteModes[h]` is NOT `"smart"` and NOT `"invert"` and NOT `"off"`.
     - `smartExcludes`: sorted unique match patterns for `[...offHosts, ...nativeDarkHosts, ...invertHosts]`.
     - `invertMatches`: sorted unique match patterns for `invertHosts`.
     - Always includes `td-smart`:
       ```js
       {
         id: "td-smart",
         matches: ["http://*/*", "https://*/*"],
         ...(smartExcludes.length > 0 ? { excludeMatches: smartExcludes } : {}),
         css: ["src/content/prepaint.css", "src/content/smart-dark.css"],
         js: ["src/shared/constants.js", "src/shared/color.js", "src/content/boot.js", "src/content/scanner.js"],
         cssOrigin: "user",
         runAt: "document_start",
         allFrames: true,
         persistAcrossSessions: true
       }
       ```
     - Includes `td-invert` ONLY when `invertMatches.length > 0`:
       ```js
       {
         id: "td-invert",
         matches: invertMatches,
         css: ["src/content/invert-fallback.css"],
         js: ["src/shared/constants.js", "src/content/invert-boot.js"],
         cssOrigin: "user",
         runAt: "document_start",
         allFrames: false,
         persistAcrossSessions: true
       }
       ```
     - **CRITICAL CHECK**: `td-invert` MUST NOT include `prepaint.css` and MUST set `allFrames: false` to prevent white-inversion and double-inversion bugs.

#### Step 1: Write Tests First (`tests/unit/state.test.js`)
Test every function above including edge cases:
- URLs with uppercase, ports, paths, trailing dots, `localhost`, `127.0.0.1`, `about:blank`, `moz-extension://id/page.html`, `file:///tmp/a.html`, malformed strings.
- `sanitizeState(null)`, `sanitizeState({ globalEnabled: "yes", siteModes: { "bad host": "off", "ok.com": "invalid" } })`.
- `setSiteMode` adding `"off"`, switching to `"auto"` (removes key).
- `cacheNativeDark` refusing to cache when user forced `"smart"`, returning `cached: false` when already cached, and evicting oldest entry at 501 entries.
- `buildScriptPlan` when `globalEnabled: false` (returns `colorSchemeValue: null`, `scripts: []`).
- `buildScriptPlan` when `globalEnabled: true` with mixed `off`, `invert`, `nativeDark`, and forced `smart` override on a `nativeDark` host (forced `smart` MUST NOT be in `excludeMatches`!).
- Verify `td-invert` does NOT contain `prepaint.css` and has `allFrames: false`.

Run `npm test` and confirm `state.test.js` FAILS.

#### Step 2: Implement `src/shared/state.js`
Implement cleanly using `constants.js` (loaded via `require("./constants.js")` in Node or `root.TrulyDark` in browser).

#### Step 3: Verification Gate
```bash
npm test
```
Expected: `manifest.test.js` + `state.test.js` 100% pass.

#### Step 4: Commit
```bash
git add src/shared/state.js tests/unit/state.test.js
git commit -m "feat(state): add pure state normalization and content script planner"
```

---

### Milestone M2: Pure Color Math & Non-Destructive Element Classifier (`src/shared/color.js`)

- **Branch**: `feat/color-classifier`
- **Goal**: Build the exact color math and element classification engine that powers both native-dark detection and non-destructive Smart Dark styling without touching saturated brand buttons, media, or `position: fixed`.

#### Files to Create
1. `tests/unit/color.test.js`
2. `src/shared/color.js`

#### Exact Mathematical Specifications

1. `parseCssColor(cssValue)`
   - Parses computed CSS strings returned by `getComputedStyle`:
     - `rgb(r, g, b)` and `rgba(r, g, b, a)` (comma syntax and modern space/slash syntax `rgb(255 255 255 / 0.5)`).
     - `"transparent"` -> `{ r: 0, g: 0, b: 0, a: 0 }`.
   - Returns `{ r, g, b, a }` with `r, g, b` integers in `[0, 255]` and `a` float in `[0, 1]`, or `null` if unparseable.
2. `relativeLuminance(r, g, b)`
   - Standard WCAG 2.1 formula:
     - For each channel `c in [r, g, b]`: `s = c / 255`; `lin = s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)`.
     - Return `0.2126 * R + 0.7152 * G + 0.0722 * B` (range `0.0` black to `1.0` white).
3. `rgbToHsl(r, g, b)`
   - Standard conversion returning `{ h, s, l }` where `h` is `[0, 360)`, `s` is `[0, 1]`, `l` is `[0, 1]`.
4. `contrastRatio(lum1, lum2)`
   - `(Math.max(lum1, lum2) + 0.05) / (Math.min(lum1, lum2) + 0.05)`.
5. `isNativeDarkSample({ htmlBg, bodyBg, bodyColor, metaColorScheme })`
   - Decides if a website is already natively dark:
     - Parse `bodyBg` and `htmlBg`. Pick `effectiveBg`: use `bodyBg` if `bodyBg && bodyBg.a >= 0.5`, else `htmlBg` if `htmlBg && htmlBg.a >= 0.5`, else `null`.
     - Parse `bodyColor`.
     - Case 1: `effectiveBg` exists (opaque background defined by site):
       - Compute `bgLum = relativeLuminance(effectiveBg.r, effectiveBg.g, effectiveBg.b)`.
       - If `bgLum <= 0.12`:
         - If `!bodyColor` or `relativeLuminance(bodyColor.r, bodyColor.g, bodyColor.b) >= 0.25`, return `true`.
       - Otherwise return `false`.
     - Case 2: `effectiveBg` is `null` (both `html` and `body` are transparent, relying on browser canvas):
       - Check `metaColorScheme` string (lowercased). If it contains `"dark"` AND `bodyColor` has luminance `>= 0.35`, return `true`.
       - Otherwise return `false` (classic unstyled HTML page with black text on default canvas).
6. `classifyBackground(cssColor, tagName)`
   - Parses `cssColor`. If `!parsed` or `parsed.a < 0.25`, returns `null` (do not touch transparent elements).
   - Compute `lum = relativeLuminance(r, g, b)` and `hsl = rgbToHsl(r, g, b)`.
   - **Preserve brand/status colors**:
     - If `hsl.s >= 0.28 && lum <= 0.78`, return `null` (preserves blue `#2563eb` buttons, red `#dc2626` alerts, green `#16a34a` badges, orange warnings, purple tags).
   - **Classify bright or light-pastel backgrounds**:
     - If `lum >= 0.94`: return `"base"` (pure white `#fff`, off-white `#f8f9fa` -> mapped to `#000000` for large containers, or `"surface"` for interactive/structural tags `HEADER`, `NAV`, `ASIDE`, `FOOTER`, `DIALOG`, `TABLE`, `THEAD`, `TH`, `PRE`, `CODE`, `BUTTON`).
     - If `lum >= 0.40 && hsl.s < 0.28`: return `"surface"` (light gray cards `#e5e7eb`, `#f3f4f6`, `#d1d5db` -> `#0d0d0d`).
     - If `lum > 0.78`: return `"surface"` (very bright pastel backgrounds like `#eef6ff` or `#fef9c3` that would glare painfully on OLED -> `#0d0d0d`).
     - Otherwise return `null` (already dark or medium-dark).
7. `classifyTextColor(cssColor, isLink)`
   - Parses `cssColor`. If `!parsed` or `parsed.a < 0.25`, return `null`.
   - Compute `lum = relativeLuminance(r, g, b)` and `hsl = rgbToHsl(r, g, b)`.
   - If `isLink`:
     - If `lum < 0.25` (dark blue `#0000ee` or dark purple `#551a8b` links unreadable on black): return `"link"`.
     - Otherwise return `null`.
   - For non-link text:
     - If `lum < 0.30 && hsl.s < 0.35` (black, charcoal, dark gray `#000`..`#666`): return `"primary"`.
     - If `lum < 0.18` (very dark colored text unreadable on `#000000`, contrast < 4.5): return `"primary"`.
     - Otherwise return `null` (keeps readable colored accents like `#22c55e`, `#f59e0b`, `#60a5fa`).
8. `classifyBorderColor(cssColor, borderWidthPx)`
   - If `!(borderWidthPx > 0)`, return `null`.
   - Parses `cssColor`. If `!parsed` or `parsed.a < 0.25`, return `null`.
   - Compute `lum = relativeLuminance(r, g, b)` and `hsl = rgbToHsl(r, g, b)`.
   - If `hsl.s < 0.25 && (lum > 0.55 || lum < 0.04)`: return `"subtle"` (replaces harsh white/light-gray or invisible pure-black borders with `#262626`).
   - Otherwise return `null`.
9. `decideElementAttributes(snapshot)`
   - Pure wrapper taking:
     ```js
     {
       tagName: "DIV",
       bgColor: "rgb(255, 255, 255)",
       textColor: "rgb(17, 24, 39)",
       borderColor: "rgb(229, 231, 235)",
       borderWidthPx: 1,
       hasBackgroundImage: false,
       isLink: false,
       isSmallSvg: false,
       svgFillOrColor: null
     }
     ```
   - Skips media tags immediately: `IMG`, `VIDEO`, `PICTURE`, `CANVAS`, `IFRAME`, `AUDIO`, `SOURCE`, `TRACK`, `OBJECT`, `EMBED` -> returns `{ surface: null, text: null, border: null, svg: null }`.
   - If `tagName === "SVG"`:
     - If `snapshot.isSmallSvg` and `snapshot.svgFillOrColor`: parse it; if `parsed && parsed.a >= 0.3 && relativeLuminance(r, g, b) < 0.15 && rgbToHsl(r, g, b).s < 0.3`, return `{ surface: null, text: null, border: null, svg: "light" }`.
     - Otherwise return all `null` (never corrupt large SVG illustrations/charts).
   - If `snapshot.hasBackgroundImage`: set `surface = null` (never cover photo/banner backgrounds), still evaluate `text` and `border` ONLY if `surface` is not needed? Wait: if an element has a bright photo background image, changing text on top of a photo could reduce contrast -> **safer rule**: if `snapshot.hasBackgroundImage === true`, return `{ surface: null, text: null, border: null, svg: null }`!
   - Otherwise return:
     - `surface`: `classifyBackground(snapshot.bgColor, snapshot.tagName)`
     - `text`: `classifyTextColor(snapshot.textColor, snapshot.isLink)`
     - `border`: `classifyBorderColor(snapshot.borderColor, snapshot.borderWidthPx)`
     - `svg`: `null`

#### Step 1: Write Tests First (`tests/unit/color.test.js`)
Write thorough unit tests covering:
- `parseCssColor`: `rgb()`, `rgba()`, space-separated `rgb(10 20 30 / 0.5)`, `transparent`, invalid string -> `null`.
- `relativeLuminance`: pure black `0`, pure white `1`, mid-gray.
- `isNativeDarkSample`:
  - GitHub-style `#0d1117` bg + `#c9d1d9` text -> `true`.
  - White page `#ffffff` bg + `#000000` text -> `false`.
  - Transparent html/body with `<meta name="color-scheme" content="dark">` and light text -> `true`.
  - Transparent html/body with black text (unstyled HTML) -> `false`.
- `classifyBackground`:
  - White `#ffffff` on `DIV` -> `"base"`; on `NAV` / `BUTTON` / `PRE` -> `"surface"`.
  - Light gray `#f3f4f6` on `DIV` -> `"surface"`.
  - Saturated brand blue `rgb(37, 99, 235)` -> `null` (preserved!).
  - Saturated alert red `rgb(220, 38, 38)` -> `null` (preserved!).
  - Already dark `rgb(18, 18, 18)` -> `null`.
  - Transparent `rgba(0, 0, 0, 0)` -> `null`.
- `classifyTextColor`:
  - Black text -> `"primary"`.
  - Dark blue link `rgb(0, 0, 238)` with `isLink: true` -> `"link"`.
  - Already light text `rgb(230, 230, 230)` -> `null`.
  - Bright green accent `rgb(34, 197, 94)` -> `null`.
- `decideElementAttributes`:
  - `IMG` / `VIDEO` / `CANVAS` -> all `null`.
  - Element with `hasBackgroundImage: true` -> all `null`.
  - Small black `<svg>` (`isSmallSvg: true`, `rgb(0,0,0)`) -> `svg: "light"`.
  - Large `<svg>` (`isSmallSvg: false`) -> all `null`.
  - Colored small `<svg>` (`rgb(220, 38, 38)`) -> all `null`.

Run `npm test` and confirm `color.test.js` FAILS.

#### Step 2: Implement `src/shared/color.js`

#### Step 3: Verification Gate
```bash
npm test
```
Expected: all tests in `manifest.test.js`, `state.test.js`, `color.test.js` pass.

#### Step 4: Commit
```bash
git add src/shared/color.js tests/unit/color.test.js
git commit -m "feat(color): add WCAG color math and non-destructive element classifier"
```

---

### Milestone M3: Background Sync Engine & Message Router (`src/background/`)

- **Branch**: `feat/background-script-sync`
- **Goal**: Connect `buildScriptPlan` to Firefox `browser.scripting` and `browser.browserSettings` with serialized concurrency protection and full popup/content message handling.

#### Files to Create
1. `tests/unit/script-sync.test.js`
2. `src/background/script-sync.js`
3. `src/background/index.js`

#### Exact Design of `src/background/script-sync.js`
Make `createSyncController(browserApi)` dependency-injectable so Node unit tests can pass a fake `browserApi` without needing Firefox!

Functions on `createSyncController(browserApi)`:
1. `loadState()`:
   - Reads `await browserApi.storage.local.get(STORAGE_KEY)`, passes through `sanitizeState(...)`.
2. `saveState(state)`:
   - Writes `await browserApi.storage.local.set({ [STORAGE_KEY]: state })`.
3. `applyStateToBrowser(state)`:
   - Wrapped in an internal promise queue (`syncQueue`) so concurrent calls NEVER collide on script IDs!
   - Step A: Gets registered scripts (`await browserApi.scripting.getRegisteredContentScripts()`), filters IDs belonging to us (`Object.values(SCRIPT_IDS)`), and calls `unregisterContentScripts({ ids })` if non-empty.
   - Step B: Calls `plan = buildScriptPlan(state)`.
   - Step C: If `plan.colorSchemeValue === "dark"`: calls `await browserApi.browserSettings.overrideContentColorScheme.set({ value: "dark" })`. Else calls `await browserApi.browserSettings.overrideContentColorScheme.clear({})`. (Wrap `browserSettings` call in `try/catch` and log error if unavailable so a policy-locked Firefox setting never breaks script registration!).
   - Step D: If `plan.scripts.length > 0`, calls `await browserApi.scripting.registerContentScripts(plan.scripts)`.
4. `notifyTabAfterChange(tabId, action)`:
   - If `typeof tabId !== "number"`, do nothing.
   - If `action === "disable"`: try `await browserApi.tabs.sendMessage(tabId, { type: "TD_DISABLE_LIVE" })`; ignore errors if tab has no content script.
   - If `action === "reload"`: try `await browserApi.tabs.reload(tabId)`; ignore errors on privileged tabs.
5. `handleMessage(message)`:
   - Implements all 5 inbound message types from Section 3.2:
     - `GET_POPUP_STATE`: loads state, returns `{ ok: true, globalEnabled, hostname: normalized, mode, isCachedNativeDark, effectiveStatus }`.
     - `SET_GLOBAL_ENABLED`: updates `globalEnabled`, saves state, runs `applyStateToBrowser`, then calls `notifyTabAfterChange(tabId, enabled ? "reload" : "disable")`.
     - `SET_SITE_MODE`: validates `hostname` & `mode`, updates via `setSiteMode`, saves state, runs `applyStateToBrowser`, then calls `notifyTabAfterChange(tabId, mode === "off" ? "disable" : "reload")`.
     - `CACHE_NATIVE_DARK`: runs `cacheNativeDark(state, hostname)`; ONLY if `cached === true`, saves state and runs `applyStateToBrowser` (avoids pointless re-registration on repeated messages!).
     - `CLEAR_NATIVE_CACHE`: runs `clearNativeCache(state, hostname)`, saves state, runs `applyStateToBrowser`, reloads `tabId` if provided.
     - Unknown type -> `{ ok: false, error: "Unknown message type" }`.

#### Exact Design of `src/background/index.js`
Thin wiring entrypoint (~25 lines):
- Creates `controller = createSyncController(browser)`.
- Registers:
  - `browser.runtime.onInstalled.addListener(() => controller.syncFromStorage())`
  - `browser.runtime.onStartup.addListener(() => controller.syncFromStorage())`
  - `browser.runtime.onMessage.addListener((message) => controller.handleMessage(message))`
- Also calls `controller.syncFromStorage()` safely on initial load? NO: only in `onInstalled` and `onStartup` (MV3 event pages wake up on every popup message; re-registering scripts on every wake-up wastes work and risks racing navigation!).

#### Step 1: Write Tests First (`tests/unit/script-sync.test.js`)
Build a tiny in-memory `createFakeBrowser()` mock in the test file (records calls to `storage.local`, `scripting.registerContentScripts`, `scripting.unregisterContentScripts`, `browserSettings.overrideContentColorScheme`, `tabs.sendMessage`, `tabs.reload`).
Test:
- Initial `syncFromStorage()` registers `td-smart` with `cssOrigin: "user"`, `runAt: "document_start"`, `persistAcrossSessions: true`, and sets `overrideContentColorScheme` to `"dark"`.
- `SET_GLOBAL_ENABLED(false)` unregisters scripts, clears `overrideContentColorScheme`, and sends `TD_DISABLE_LIVE` to active tab.
- `SET_SITE_MODE("example.com", "off", 7)` adds `*://example.com/*` to `td-smart.excludeMatches` and sends `TD_DISABLE_LIVE` to tab 7.
- `SET_SITE_MODE("docs.com", "invert", 9)` excludes `*://docs.com/*` from `td-smart`, registers `td-invert` matching `*://docs.com/*` with `allFrames: false`, and reloads tab 9.
- `CACHE_NATIVE_DARK("github.com")` registers `*://github.com/*` in `excludeMatches` once; a second identical call does NOT re-register scripts.
- Concurrent `SET_SITE_MODE` calls execute sequentially without throwing `Duplicate script ID`.

Run `npm test` and confirm `script-sync.test.js` FAILS.

#### Step 2: Implement `src/background/script-sync.js` and `src/background/index.js`

#### Step 3: Verification Gate
```bash
npm test
```
Expected: all unit tests pass.

#### Step 4: Commit
```bash
git add src/background/script-sync.js src/background/index.js tests/unit/script-sync.test.js
git commit -m "feat(background): add serialized script registration and message router"
```

---

### Milestone M4: Zero-Flashbang CSS Stylesheets & Synchronous Boot (`src/content/*.css`, `boot.js`, `invert-boot.js`)

- **Branch**: `feat/zero-flashbang-css-and-boot`
- **Goal**: Author the exact user-origin CSS stylesheets and the 0ms synchronous paint shield with hard 150ms fail-safe.

#### Files to Create
1. `src/content/prepaint.css`
2. `src/content/smart-dark.css`
3. `src/content/invert-fallback.css`
4. `src/content/boot.js`
5. `src/content/invert-boot.js`
6. `tests/unit/scanner-logic.test.js` (initial tests for `boot.js` shield lifecycle & CSS invariants)

#### Exact CSS Files

1. `src/content/prepaint.css`:
```css
:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) {
  color-scheme: dark !important;
  background-color: #000000 !important;
  color: #e6e6e6 !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) body {
  background-color: #000000 !important;
  color: #e6e6e6 !important;
}

:root[data-td-shield="1"]:not([data-td-disabled="1"]) body {
  opacity: 0 !important;
}
```

2. `src/content/smart-dark.css`:
```css
:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) {
  --td-bg-base: #000000;
  --td-bg-surface: #0d0d0d;
  --td-bg-elevated: #161616;
  --td-border: #262626;
  --td-text-primary: #e6e6e6;
  --td-text-muted: #a3a3a3;
  --td-link: #6aa9ff;
  --td-link-visited: #b18cff;
}

/* Native form inputs & scrollbars: dark from millisecond 0 */
:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="image"]):not([type="button"]):not([type="submit"]):not([type="reset"]),
:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) textarea,
:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) select {
  background-color: #161616 !important;
  color: #e6e6e6 !important;
  border-color: #2e2e2e !important;
  color-scheme: dark !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) ::placeholder {
  color: #8a8a8a !important;
  opacity: 1 !important;
}

/* Selective scanner overrides (user origin !important beats inline white styles) */
:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-surface="base"] {
  background-color: #000000 !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-surface="surface"] {
  background-color: #0d0d0d !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-surface="elevated"] {
  background-color: #161616 !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-text="primary"] {
  color: #e6e6e6 !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-text="link"] {
  color: #6aa9ff !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-border="subtle"] {
  border-color: #262626 !important;
}

:root:not([data-td-disabled="1"]):not([data-td-probe="1"]) [data-td-svg="light"] {
  filter: brightness(0) invert(0.9) !important;
}
```

3. `src/content/invert-fallback.css`:
```css
/* NOTE: #ffffff inverted by filter: invert(1) renders as #000000 OLED black! */
:root:not([data-td-disabled="1"]) {
  color-scheme: dark !important;
  background-color: #ffffff !important;
  filter: invert(1) hue-rotate(180deg) !important;
}

:root:not([data-td-disabled="1"]) img,
:root:not([data-td-disabled="1"]) video,
:root:not([data-td-disabled="1"]) canvas,
:root:not([data-td-disabled="1"]) svg image {
  filter: invert(1) hue-rotate(180deg) !important;
}
```

#### Exact Behavior of `src/content/boot.js`
Runs synchronously at `document_start`:
1. Guard: if `!document.documentElement`, return.
2. Synchronously set `document.documentElement.dataset.tdShield = "1"`.
3. Define `releaseShield()` (idempotent: clears timer + deletes `document.documentElement.dataset.tdShield`).
4. Arm `setTimeout(releaseShield, SHIELD_TIMEOUT_MS)` (`150ms`).
5. Expose `globalThis.TrulyDarkBoot = { releaseShield }`.

#### Exact Behavior of `src/content/invert-boot.js`
Runs at `document_start` on `td-invert` sites:
1. Listens to `browser.runtime.onMessage`: when `message && message.type === "TD_DISABLE_LIVE"`, sets `document.documentElement.dataset.tdDisabled = "1"` and replies `{ ok: true }`.

#### Step 1: Write Tests First (`tests/unit/scanner-logic.test.js`)
Write tests checking:
- `prepaint.css` contains `:root:not([data-td-disabled="1"]):not([data-td-probe="1"])` and `#000000 !important` and `data-td-shield="1"`.
- `smart-dark.css` does NOT contain `filter: invert` on `:root`, `html`, or `body` (invariant #6).
- `invert-fallback.css` sets `background-color: #ffffff !important` (NOT `#000000`, which would invert to white!).
- `boot.js` (tested with a tiny fake `document.documentElement` and fake `setTimeout`) sets `tdShield = "1"` synchronously on load, and `releaseShield()` removes it and clears the timer.

Run `npm test` and confirm FAIL.

#### Step 2: Implement CSS & Boot Files

#### Step 3: Verification Gate
```bash
npm test
```

#### Step 4: Commit
```bash
git add src/content/prepaint.css src/content/smart-dark.css src/content/invert-fallback.css src/content/boot.js src/content/invert-boot.js tests/unit/scanner-logic.test.js
git commit -m "feat(content): add zero-flashbang user stylesheets and synchronous boot shield"
```

---

### Milestone M5: Synchronous Native-Dark Probe & Throttled Viewport Scanner (`src/content/scanner.js`)

- **Branch**: `feat/smart-dom-scanner`
- **Goal**: Implement `src/content/scanner.js` with synchronous single-turn native-dark detection, viewport-first initial pass, 25ms CPU budget, throttled `childList`-only `MutationObserver`, and live disable listener.

#### Files to Create / Update
1. `tests/unit/scanner-logic.test.js` (add scanner behavior tests with lightweight fake DOM)
2. `src/content/scanner.js`

#### Exact Algorithm for `src/content/scanner.js`

Structure the logic inside a testable factory `createScannerController({ doc, win, browserApi, colorApi, constants, releaseShield })` (exported in Node for unit testing, auto-invoked in browser!).

1. **Synchronous Native-Dark Probe (`probeNativeDark()`)**:
   - Inside ONE synchronous function (NO `await`!):
     ```js
     const root = doc.documentElement;
     root.dataset.tdProbe = "1";
     let htmlBg = "";
     let bodyBg = "";
     let bodyColor = "";
     try {
       htmlBg = win.getComputedStyle(root).backgroundColor || "";
       if (doc.body) {
         const bodyStyle = win.getComputedStyle(doc.body);
         bodyBg = bodyStyle.backgroundColor || "";
         bodyColor = bodyStyle.color || "";
       }
     } finally {
       delete root.dataset.tdProbe;
     }
     ```
   - Read `<meta name="color-scheme">` content if present.
   - Return `colorApi.isNativeDarkSample({ htmlBg, bodyBg, bodyColor, metaColorScheme })`.

2. **Element Processing (`processElement(el)`)**:
   - Skip if `!el || el.nodeType !== 1 || scanned.has(el)`.
   - Skip `HTML`, `HEAD`, `SCRIPT`, `STYLE`, `LINK`, `META`, `NOSCRIPT`, `BR`, `HR`, `WBR`.
   - Mark `scanned.add(el)` immediately (prevents duplicate work).
   - Read `style = win.getComputedStyle(el)`.
   - If `style.display === "none" || style.visibility === "hidden"`, return.
   - Check `hasBackgroundImage`: `Boolean(style.backgroundImage && style.backgroundImage !== "none")`.
   - For `SVG`: compute bounding rect (`rect = el.getBoundingClientRect()`); `isSmallSvg = rect.width > 0 && rect.width <= 64 && rect.height > 0 && rect.height <= 64`; `svgFillOrColor = (style.fill && style.fill !== "none") ? style.fill : style.color`.
   - Compute `borderWidthPx = parseFloat(style.borderTopWidth) || parseFloat(style.borderBottomWidth) || parseFloat(style.borderLeftWidth) || parseFloat(style.borderRightWidth) || 0`.
   - Call `attrs = colorApi.decideElementAttributes({ tagName: el.tagName, bgColor: style.backgroundColor, textColor: style.color, borderColor: style.borderTopColor, borderWidthPx, hasBackgroundImage, isLink: el.tagName === "A", isSmallSvg, svgFillOrColor })`.
   - Apply non-null attributes (`el.dataset.tdSurface`, `el.dataset.tdText`, `el.dataset.tdBorder`, `el.dataset.tdSvg`).

3. **Initial Pass (`runInitialPass()`)**:
   - Step 1: If `disabled`, return.
   - Step 2: Run `probeNativeDark()`.
     - If `true`:
       - Set `doc.documentElement.dataset.tdDisabled = "1"`.
       - Call `releaseShield()`.
       - Stop observer if running.
       - If `win === win.top` and `win.location && win.location.hostname`:
         - Fire-and-forget `browserApi.runtime.sendMessage({ type: "CACHE_NATIVE_DARK", hostname: win.location.hostname })`.
       - Return.
   - Step 3 (Light site confirmed):
     - Walk elements under `doc.body` using `doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT)` (or `querySelectorAll("*")` fallback).
     - Prioritize viewport elements first or scan in document order with a **hard 25ms time budget** (`performance.now() - start < SCAN_BUDGET_MS`).
     - Any remaining elements beyond the 25ms budget are queued into `pendingQueue` for asynchronous batch draining.
     - **Immediately call `releaseShield()`** as soon as the initial viewport budget completes!
     - Schedule `drainPendingQueue()` via `requestAnimationFrame` / `setTimeout(..., 16)` in chunks of `MUTATION_BATCH_SIZE = 150`.
   - Step 4: Start `MutationObserver` on `doc.body` with `{ childList: true, subtree: true }` ONLY (NEVER `attributes: true`!).
     - On mutations: collect added Element nodes (`node.nodeType === 1`) and their Element descendants into `pendingQueue`, then schedule a single debounced `drainPendingQueue()` if not already scheduled.
   - Step 5: On `window.addEventListener("load", ...)` (once):
     - Some sites load external `<link rel="stylesheet">` slightly after `DOMContentLoaded` and turn dark only when CSS finishes.
     - Run `probeNativeDark()` ONE more time on `load`. If it now returns `true`, disable live and emit `CACHE_NATIVE_DARK` (if top frame). Otherwise scan any unscanned elements added before `load`.

4. **Live Disable Listener**:
   - `browserApi.runtime.onMessage.addListener((msg) => ...)`:
     - On `TD_DISABLE_LIVE`: set `disabled = true`, set `doc.documentElement.dataset.tdDisabled = "1"`, call `releaseShield()`, disconnect `MutationObserver`, clear `pendingQueue`, return `Promise.resolve({ ok: true })`.

#### Step 1: Write Tests First (`tests/unit/scanner-logic.test.js`)
Extend `tests/unit/scanner-logic.test.js` with unit tests using a small fake DOM:
- Native-dark site: `probeNativeDark()` sets `data-td-probe="1"` BEFORE reading `getComputedStyle`, deletes `data-td-probe` BEFORE returning, sets `data-td-disabled="1"`, releases shield, and sends `CACHE_NATIVE_DARK` when `win === win.top`.
- Native-dark iframe (`win !== win.top`): sets `data-td-disabled="1"` locally but does **NOT** send `CACHE_NATIVE_DARK`.
- Light site: tags white `DIV` with `data-td-surface="base"`, black text with `data-td-text="primary"`, leaves blue brand button untouched, leaves `IMG` untouched, releases shield.
- `TD_DISABLE_LIVE` message sets `data-td-disabled="1"`, disconnects observer, and replies `{ ok: true }`.

Run `npm test` and confirm new tests FAIL.

#### Step 2: Implement `src/content/scanner.js`

#### Step 3: Verification Gate
```bash
npm test
```
Expected: all unit tests pass.

#### Step 4: Commit
```bash
git add src/content/scanner.js tests/unit/scanner-logic.test.js
git commit -m "feat(content): add synchronous native-dark probe and throttled viewport scanner"
```

---

### Milestone M6: Minimal True-Dark Popup UI (`src/popup/`)

- **Branch**: `feat/popup-controls`
- **Goal**: Build a fast, zero-dependency, OLED-dark popup (`280px` wide) giving 1-click control over global toggle, per-site mode (`Auto`, `Force Dark`, `Invert`, `Off`), current status badge, and native-dark cache reset.

#### Files to Create
1. `src/popup/popup.html`
2. `src/popup/popup.css`
3. `src/popup/popup.js`

#### Exact Popup Spec
- Width: `280px`, background `#000000`, card surface `#0d0d0d`, border `#262626`, text `#e6e6e6`, accent `#6aa9ff`, system font stack (`system-ui, -apple-system, sans-serif`).
- Controls:
  1. **Header row**: Title `"Truly Dark"` + global ON/OFF toggle button (`id="global-toggle"`, accessible `role="switch"`, `aria-checked`).
  2. **Current Site Card**:
     - Hostname label (`id="site-host"`, e.g. `example.com` or `"Protected Firefox page"` when unsupported).
     - Status pill (`id="site-status"`, e.g. `Smart Dark`, `Native Dark (skipped)`, `Invert Fallback`, `Off`, `Paused`).
     - 4-button mode selector (`Auto`, `Force Dark`, `Invert`, `Off`) corresponding to `auto`, `smart`, `invert`, `off`. Disabled when `!globalEnabled` or unsupported URL (`about:*`, `addons.mozilla.org`).
  3. **Footer row**:
     - Button `"Re-detect site"` (visible only when `isCachedNativeDark === true`, sends `CLEAR_NATIVE_CACHE` for current hostname).
     - Button `"Clear cache"` (clears entire `nativeDarkCache`).
- Script loading order in `popup.html`:
  ```html
  <script src="../shared/constants.js"></script>
  <script src="../shared/state.js"></script>
  <script src="popup.js"></script>
  ```
- `popup.js` behavior:
  - Queries `await browser.tabs.query({ active: true, currentWindow: true })`.
  - Extracts `tabId = tab.id` and `hostname = TrulyDark.normalizeHostname(tab.url || "")`.
  - Calls `browser.runtime.sendMessage({ type: "GET_POPUP_STATE", hostname })` and renders UI.
  - Clicking any control sends the corresponding message (`SET_GLOBAL_ENABLED`, `SET_SITE_MODE`, `CLEAR_NATIVE_CACHE`) and re-fetches popup state so UI stays in sync.

#### Step 1: Add Popup Contract Test
Add a lightweight assertion in `tests/unit/manifest.test.js` verifying `src/popup/popup.html`, `src/popup/popup.css`, and `src/popup/popup.js` exist and `popup.html` references `constants.js`, `state.js`, and `popup.js` without `type="module"`.

Run `npm test` and confirm FAIL.

#### Step 2: Implement `popup.html`, `popup.css`, `popup.js`

#### Step 3: Verification Gate
```bash
npm test
```

#### Step 4: Commit
```bash
git add src/popup/popup.html src/popup/popup.css src/popup/popup.js tests/unit/manifest.test.js
git commit -m "feat(popup): add true-dark popup with per-site mode and global controls"
```

---

### Milestone M7: Local Flashbang & Visual Regression Test Harness + End-to-End Firefox Audit

- **Branch**: `test/visual-flashbang-fixtures`
- **Goal**: Build a zero-dependency local HTTP fixture server that intentionally triggers the exact flashbang and breakage scenarios that defeat Dark Reader, then verify every scenario live in Firefox 140+.

#### Files to Create
1. `tests/fixtures/server.js`
2. `tests/fixtures/index.html`
3. `tests/fixtures/white-page.html`
4. `tests/fixtures/heavy-inline-white.html`
5. `tests/fixtures/native-dark.html`
6. `tests/fixtures/dark-hardcoded.html`
7. `tests/fixtures/fixed-navbar-and-media.html`
8. `tests/fixtures/svg-and-forms.html`

#### Exact Fixture Requirements

1. `tests/fixtures/server.js`:
   - Uses Node built-in `http`, `fs`, `path` on `127.0.0.1:4173`.
   - Serves all `.html` files in `tests/fixtures/`.
   - **Critical route `/slow-stream`**:
     - Sets `Content-Type: text/html; charset=utf-8`.
     - Immediately writes `<!doctype html><html><head><title>Slow Stream Flashbang Test</title><style>html,body{background:#ffffff !important;color:#000000 !important;}</style></head>`.
     - Waits **600ms** (`setTimeout`), then writes `<body><div style="background:#ffffff !important;padding:40px;min-height:100vh"><h1>Loaded after 600ms</h1><p>If you saw white during the 600ms wait or on F5 refresh, flashbang protection FAILED.</p></div></body></html>` and ends response!
   - **Critical route `/delayed-dark-css`**:
     - Serves an HTML page referencing `/slow-dark.css` (delayed 200ms) which sets `body { background: #111318; color: #e5e7eb; }` to verify the `window.load` native-dark re-probe.

2. Fixture HTML pages:
   - `white-page.html`: classic `#ffffff` background, `#111111` text, `#f3f4f6` cards, `#e5e7eb` borders, default blue `#0000ee` links.
   - `heavy-inline-white.html`: 500 `<div style="background: #ffffff !important; color: #000000 !important">` cards + a button that injects 300 more white cards dynamically (verifies `MutationObserver` throttling and inline `!important` defeat).
   - `native-dark.html`: `<meta name="color-scheme" content="light dark">` + `@media (prefers-color-scheme: dark) { body { background: #0f172a; color: #f8fafc; } }`.
   - `dark-hardcoded.html`: `body { background: #121212; color: #e0e0e0; }` with NO `prefers-color-scheme` media query.
   - `fixed-navbar-and-media.html`: `position: fixed; top: 0` sticky header over tall scrollable content (3000px), colored buttons (`#2563eb`, `#dc2626`, `#16a34a`), inline data-URI `<img>`, `<canvas>` drawing a colored chart, element with `background-image: linear-gradient(...)` / `url(...)`.
   - `svg-and-forms.html`: small 24x24 black `<svg>` icons (`fill="#000000"`), a large 300x200 multi-color `<svg>` chart, `<input>`, `<textarea>`, `<select>`, `<input type="checkbox">`.

#### Manual Firefox Verification Checklist (Mandatory Before Release)

1. Run `npm test` -> 100% pass.
2. Run `npm run fixtures` -> server listening on `http://127.0.0.1:4173`.
3. Open Firefox -> `about:debugging#/runtime/this-firefox` -> Load `manifest.json`.
4. Verify in DevTools Console on every fixture: zero uncaught errors.
5. **Flashbang Torture Test**:
   - Open `http://127.0.0.1:4173/slow-stream`. Press **F5** and **Ctrl+Shift+R** 10 times rapidly.
   - **PASS criteria**: viewport stays `#000000` continuously; NEVER flashes white.
6. **Inline `!important` & Dynamic DOM Test**:
   - Open `heavy-inline-white.html`. All 500 cards are `#000000`/`#0d0d0d` with readable `#e6e6e6` text. Click "Add 300 cards" -> instant dark styling with no UI freeze.
7. **Native Dark Preservation Test**:
   - Open `native-dark.html` and `dark-hardcoded.html`. Both keep their original dark palettes (`#0f172a` and `#121212`). Refresh both -> popup displays `"Native Dark (skipped)"`.
   - Switch popup to `"Force Dark"` -> site reloads in true `#000000`. Switch back to `"Auto"` -> returns to native dark.
8. **No-Breakage Test**:
   - Open `fixed-navbar-and-media.html` and scroll 2000px down.
   - **PASS criteria**: fixed navbar stays pinned to top; blue/red/green buttons keep their exact colors; `<canvas>` and `<img>` are NOT inverted.
9. **Invert Fallback Test**:
   - On `svg-and-forms.html`, switch popup to `"Invert"`.
   - **PASS criteria**: dark background (NOT white!), page inverted cleanly, small & large graphics readable, no white flash on F5 refresh.
10. **Real-World Smoke Test** (recommended sites):
    - `https://news.ycombinator.com` (classic light site -> True Dark, zero flashbang on F5)
    - `https://en.wikipedia.org` (light site with images & tables -> True Dark, images intact, zero flashbang on F5)
    - `https://github.com` (native dark -> auto-detected as Native Dark, untouched)
    - `https://www.youtube.com` (native dark SPA -> auto-detected as Native Dark, zero lag)

#### Step 4: Commit
```bash
git add tests/fixtures/
git commit -m "test(fixtures): add local flashbang and visual regression test suite"
```

---

## 5. Known Limitations & Post-v1 Roadmap (Out of Scope for Initial Build)

Do NOT implement these during `M0`-`M7`. Keep v1 small, fast, and bug-free:

- **Privileged Firefox pages** (`about:*`, `addons.mozilla.org`, `moz-extension://*`): blocked by Mozilla security policy for all WebExtensions.
- **Closed Shadow DOM**: inaccessible to content scripts by platform spec. Open Shadow DOM traversal can be added in v2 if needed.
- **Raw text drawn on `<canvas>`**: invisible to DOM scanners; users should click `"Invert"` in the popup for canvas-heavy viewers.
- **Packaging for AMO**: once `M7` passes, run `npx web-ext lint` and `npx web-ext build` to produce the `.xpi` package.
