"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const {
  createDefaultState,
  normalizeHostname,
  hostnameToMatchPattern,
  sanitizeState,
  setSiteMode,
  cacheNativeDark,
  clearNativeCache,
  getEffectiveStatus,
  buildScriptPlan,
} = require("../../src/shared/state.js");

function customState(overrides = {}) {
  return { ...createDefaultState(), ...overrides };
}

function snapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

function buildNativeCache(count) {
  const cache = {};
  for (let i = 0; i < count; i += 1) {
    cache[`host${i}.com`] = true;
  }
  return cache;
}

// createDefaultState

test("createDefaultState returns exact PLAN defaults", () => {
  assert.deepEqual(createDefaultState(), {
    version: 1,
    globalEnabled: true,
    siteModes: {},
    nativeDarkCache: {},
  });
});

test("createDefaultState returns fresh objects on every call", () => {
  const first = createDefaultState();
  const second = createDefaultState();
  assert.notStrictEqual(first, second);
  assert.notStrictEqual(first.siteModes, second.siteModes);
  assert.notStrictEqual(first.nativeDarkCache, second.nativeDarkCache);
  first.siteModes["example.com"] = "off";
  first.nativeDarkCache["example.com"] = true;
  assert.deepEqual(second, {
    version: 1,
    globalEnabled: true,
    siteModes: {},
    nativeDarkCache: {},
  });
});

// normalizeHostname

test("normalizeHostname lowercases URL with port, path, query and fragment", () => {
  assert.equal(
    normalizeHostname("https://Sub.Example.COM:8080/path?q=1#frag"),
    "sub.example.com",
  );
  assert.equal(normalizeHostname("http://EXAMPLE.com/page"), "example.com");
  assert.equal(
    normalizeHostname("https://Example.COM.:8080/path"),
    "example.com",
  );
});

test("normalizeHostname lowercases raw hostname and strips trailing dot", () => {
  assert.equal(normalizeHostname("Example.COM."), "example.com");
  assert.equal(normalizeHostname("EXAMPLE.COM"), "example.com");
  assert.equal(normalizeHostname("sub.example.com."), "sub.example.com");
  assert.equal(normalizeHostname("LOCALHOST."), "localhost");
});

test("normalizeHostname accepts localhost as raw host and as URL", () => {
  assert.equal(normalizeHostname("localhost"), "localhost");
  assert.equal(normalizeHostname("http://localhost:3000/x"), "localhost");
  assert.equal(normalizeHostname("https://LOCALHOST/"), "localhost");
});

test("normalizeHostname accepts 127.0.0.1 as raw host and as URL with port", () => {
  assert.equal(normalizeHostname("127.0.0.1"), "127.0.0.1");
  assert.equal(
    normalizeHostname("http://127.0.0.1:4173/white-page.html"),
    "127.0.0.1",
  );
});

test("normalizeHostname returns null for non-http(s) URLs", () => {
  assert.equal(normalizeHostname("about:blank"), null);
  assert.equal(normalizeHostname("moz-extension://abc123/page.html"), null);
  assert.equal(normalizeHostname("file:///tmp/a.html"), null);
});

test("normalizeHostname returns null for empty, malformed and non-string input", () => {
  assert.equal(normalizeHostname(""), null);
  assert.equal(normalizeHostname("not a host"), null);
  assert.equal(normalizeHostname("https://"), null);
  assert.equal(normalizeHostname("example.com/path"), null);
  assert.equal(normalizeHostname(null), null);
  assert.equal(normalizeHostname(undefined), null);
});

test("normalizeHostname returns null for IPv6 hosts", () => {
  assert.equal(normalizeHostname("[::1]"), null);
  assert.equal(normalizeHostname("::1"), null);
  assert.equal(normalizeHostname("http://[::1]:8080/"), null);
});

test("normalizeHostname rejects invalid labels", () => {
  const invalid = [
    "-bad.com",
    "bad-.com",
    "bad..com",
    "exam_ple.com",
    ".example.com",
    "exam ple.com",
    "example.com-",
    `${"a".repeat(64)}.com`,
  ];
  for (const host of invalid) {
    assert.equal(normalizeHostname(host), null, host);
  }
});

test("normalizeHostname accepts valid edge-case labels", () => {
  const label63 = "a".repeat(63);
  assert.equal(normalizeHostname("a.com"), "a.com");
  assert.equal(normalizeHostname("a-b.example.com"), "a-b.example.com");
  assert.equal(
    normalizeHostname("a.b.c.example.com"),
    "a.b.c.example.com",
  );
  assert.equal(normalizeHostname(`${label63}.com`), `${label63}.com`);
});

// hostnameToMatchPattern

test("hostnameToMatchPattern builds wildcard patterns for valid hosts", () => {
  assert.equal(hostnameToMatchPattern("Example.COM."), "*://example.com/*");
  assert.equal(
    hostnameToMatchPattern("https://Sub.Example.com:8080/x"),
    "*://sub.example.com/*",
  );
  assert.equal(hostnameToMatchPattern("localhost"), "*://localhost/*");
  assert.equal(hostnameToMatchPattern("127.0.0.1"), "*://127.0.0.1/*");
});

test("hostnameToMatchPattern returns null for invalid hosts", () => {
  const invalid = ["", "about:blank", "not a host", "-bad.com", "[::1]", null, undefined];
  for (const host of invalid) {
    assert.equal(hostnameToMatchPattern(host), null, String(host));
  }
});

// sanitizeState

test("sanitizeState returns defaults for nullish and corrupt top-level values", () => {
  const expected = {
    version: 1,
    globalEnabled: true,
    siteModes: {},
    nativeDarkCache: {},
  };
  for (const raw of [null, undefined, "corrupt", 42, {}, []]) {
    assert.deepEqual(sanitizeState(raw), expected, String(raw));
  }
});

test("sanitizeState drops invalid globalEnabled, hostnames, modes and cache entries", () => {
  const raw = {
    globalEnabled: "yes",
    siteModes: {
      "bad host": "off",
      "ok.com": "invalid",
      "good.com": "off",
    },
    nativeDarkCache: {
      "bad host": true,
      "good-cache.com": true,
      "false-cache.com": false,
      "string-cache.com": "true",
      "one-cache.com": 1,
    },
  };
  const before = snapshot(raw);
  assert.deepEqual(sanitizeState(raw), {
    version: 1,
    globalEnabled: true,
    siteModes: { "good.com": "off" },
    nativeDarkCache: { "good-cache.com": true },
  });
  assert.deepEqual(raw, before);
});

test("sanitizeState preserves valid values and normalizes map keys", () => {
  assert.deepEqual(
    sanitizeState({
      version: 1,
      globalEnabled: false,
      siteModes: {
        "EXAMPLE.com.": "invert",
        "Sub.Example.COM": "smart",
      },
      nativeDarkCache: { "Cache.Example.COM.": true },
    }),
    {
      version: 1,
      globalEnabled: false,
      siteModes: {
        "example.com": "invert",
        "sub.example.com": "smart",
      },
      nativeDarkCache: { "cache.example.com": true },
    },
  );
});

test("sanitizeState forces version 1 and defaults for wrongly typed fields", () => {
  const expected = {
    version: 1,
    globalEnabled: true,
    siteModes: {},
    nativeDarkCache: {},
  };
  assert.deepEqual(
    sanitizeState({ version: 999, siteModes: null, nativeDarkCache: "nope" }),
    expected,
  );
  assert.deepEqual(
    sanitizeState({ version: "1", siteModes: "nope", nativeDarkCache: 5 }),
    expected,
  );
});

test("sanitizeState drops auto site modes (auto is omitted from storage)", () => {
  assert.deepEqual(
    sanitizeState({
      siteModes: { "auto.com": "auto", "smart.com": "smart" },
    }).siteModes,
    { "smart.com": "smart" },
  );
});

// setSiteMode

test("setSiteMode adds off for a normalized hostname without mutating input", () => {
  const state = createDefaultState();
  const before = snapshot(state);
  const next = setSiteMode(state, "Example.COM.", "off");
  assert.deepEqual(next, {
    version: 1,
    globalEnabled: true,
    siteModes: { "example.com": "off" },
    nativeDarkCache: {},
  });
  assert.deepEqual(state, before);
  assert.notStrictEqual(next, state);
  assert.notStrictEqual(next.siteModes, state.siteModes);
});

test("setSiteMode accepts a URL hostname and stores only the hostname", () => {
  const next = setSiteMode(
    createDefaultState(),
    "https://Example.com:8080/path",
    "off",
  );
  assert.deepEqual(next.siteModes, { "example.com": "off" });
});

test("setSiteMode switching to auto removes only that key", () => {
  const state = customState({
    siteModes: { "example.com": "off", "other.com": "invert" },
  });
  const before = snapshot(state);
  const next = setSiteMode(state, "example.com", "auto");
  assert.deepEqual(next.siteModes, { "other.com": "invert" });
  assert.deepEqual(state, before);
});

test("setSiteMode auto on an unlisted host adds no key", () => {
  const next = setSiteMode(createDefaultState(), "example.com", "auto");
  assert.deepEqual(next.siteModes, {});
});

test("setSiteMode replaces an existing mode immutably", () => {
  const state = customState({ siteModes: { "example.com": "off" } });
  const next = setSiteMode(state, "example.com", "invert");
  assert.deepEqual(next.siteModes, { "example.com": "invert" });
  assert.deepEqual(state.siteModes, { "example.com": "off" });
});

test("setSiteMode smart and invert keep nativeDarkCache untouched", () => {
  const state = customState({
    nativeDarkCache: { "example.com": true, "other.com": true },
  });
  for (const mode of ["smart", "invert"]) {
    const next = setSiteMode(state, "example.com", mode);
    assert.deepEqual(next.siteModes, { "example.com": mode });
    assert.deepEqual(next.nativeDarkCache, {
      "example.com": true,
      "other.com": true,
    });
  }
});

test("setSiteMode with invalid hostname or mode leaves state unchanged", () => {
  const state = customState({ siteModes: { "good.com": "off" } });
  assert.deepEqual(setSiteMode(state, "example.com", "bogus"), state);
  assert.deepEqual(setSiteMode(state, "bad host", "off"), state);
  assert.deepEqual(setSiteMode(state, "", "off"), state);
  assert.deepEqual(setSiteMode(state, null, "off"), state);
});

// cacheNativeDark

test("cacheNativeDark adds a new normalized host immutably", () => {
  const state = createDefaultState();
  const before = snapshot(state);
  const result = cacheNativeDark(state, "New.Example.COM.");
  assert.equal(result.cached, true);
  assert.deepEqual(result.state.nativeDarkCache, {
    "new.example.com": true,
  });
  assert.notStrictEqual(result.state, state);
  assert.deepEqual(state, before);
});

test("cacheNativeDark refuses smart, invert and off hosts returning same state", () => {
  for (const mode of ["smart", "invert", "off"]) {
    const state = customState({ siteModes: { "example.com": mode } });
    const result = cacheNativeDark(state, "example.com");
    assert.strictEqual(result.state, state, mode);
    assert.equal(result.cached, false, mode);
    assert.deepEqual(result.state.nativeDarkCache, {}, mode);
  }
});

test("cacheNativeDark already cached returns same state with cached false", () => {
  const state = customState({
    nativeDarkCache: { "example.com": true },
  });
  const result = cacheNativeDark(state, "EXAMPLE.com.");
  assert.strictEqual(result.state, state);
  assert.equal(result.cached, false);
});

test("cacheNativeDark invalid hostname returns cached false and unchanged state", () => {
  const state = createDefaultState();
  const result = cacheNativeDark(state, "bad host");
  assert.equal(result.cached, false);
  assert.deepEqual(result.state, state);
});

test("cacheNativeDark evicts oldest entry when adding the 501st", () => {
  const state = customState({ nativeDarkCache: buildNativeCache(500) });
  const result = cacheNativeDark(state, "host500.com");
  assert.equal(result.cached, true);
  assert.equal(Object.keys(result.state.nativeDarkCache).length, 500);
  assert.equal("host0.com" in result.state.nativeDarkCache, false);
  assert.equal(result.state.nativeDarkCache["host499.com"], true);
  assert.equal(result.state.nativeDarkCache["host500.com"], true);
  assert.equal(Object.keys(state.nativeDarkCache).length, 500);
  assert.equal(state.nativeDarkCache["host0.com"], true);
});

test("cacheNativeDark adding to 499 entries evicts nothing", () => {
  const state = customState({ nativeDarkCache: buildNativeCache(499) });
  const result = cacheNativeDark(state, "host499.com");
  assert.equal(result.cached, true);
  assert.equal(Object.keys(result.state.nativeDarkCache).length, 500);
  assert.equal(result.state.nativeDarkCache["host0.com"], true);
});

// clearNativeCache

test("clearNativeCache with null clears the entire cache", () => {
  const state = customState({
    nativeDarkCache: { "a.com": true, "b.com": true },
  });
  const next = clearNativeCache(state, null);
  assert.deepEqual(next.nativeDarkCache, {});
  assert.deepEqual(state.nativeDarkCache, { "a.com": true, "b.com": true });
});

test("clearNativeCache with undefined clears the entire cache", () => {
  const state = customState({
    nativeDarkCache: { "a.com": true, "b.com": true },
  });
  assert.deepEqual(clearNativeCache(state, undefined).nativeDarkCache, {});
  assert.deepEqual(clearNativeCache(state).nativeDarkCache, {});
});

test("clearNativeCache with a hostname removes only that normalized host", () => {
  const state = customState({
    nativeDarkCache: { "a.com": true, "b.com": true, "c.com": true },
  });
  const before = snapshot(state);
  const next = clearNativeCache(state, "B.com.");
  assert.deepEqual(next.nativeDarkCache, { "a.com": true, "c.com": true });
  assert.deepEqual(state, before);
});

test("clearNativeCache with an uncached hostname keeps other entries", () => {
  const state = customState({ nativeDarkCache: { "a.com": true } });
  assert.deepEqual(clearNativeCache(state, "missing.com").nativeDarkCache, {
    "a.com": true,
  });
});

// getEffectiveStatus

test("getEffectiveStatus disabled-global takes precedence over everything", () => {
  const state = customState({
    globalEnabled: false,
    siteModes: { "example.com": "off" },
    nativeDarkCache: { "example.com": true },
  });
  assert.equal(getEffectiveStatus(state, "example.com"), "disabled-global");
  assert.equal(getEffectiveStatus(state, "about:blank"), "disabled-global");
});

test("getEffectiveStatus unsupported-url for invalid hostnames when enabled", () => {
  const state = createDefaultState();
  assert.equal(getEffectiveStatus(state, "about:blank"), "unsupported-url");
  assert.equal(getEffectiveStatus(state, ""), "unsupported-url");
  assert.equal(getEffectiveStatus(state, null), "unsupported-url");
  assert.equal(getEffectiveStatus(state, "not a host"), "unsupported-url");
});

test("getEffectiveStatus returns off for off hosts, including normalized input", () => {
  const state = customState({ siteModes: { "example.com": "off" } });
  assert.equal(getEffectiveStatus(state, "example.com"), "off");
  assert.equal(getEffectiveStatus(state, "EXAMPLE.com."), "off");
  assert.equal(
    getEffectiveStatus(state, "https://Example.com:8080/x"),
    "off",
  );
});

test("getEffectiveStatus returns invert for invert hosts", () => {
  const state = customState({ siteModes: { "example.com": "invert" } });
  assert.equal(getEffectiveStatus(state, "example.com"), "invert");
});

test("getEffectiveStatus forced smart wins over nativeDarkCache", () => {
  const state = customState({
    siteModes: { "example.com": "smart" },
    nativeDarkCache: { "example.com": true },
  });
  assert.equal(getEffectiveStatus(state, "example.com"), "smart");
});

test("getEffectiveStatus returns native-dark from cache", () => {
  const state = customState({
    nativeDarkCache: { "example.com": true },
  });
  assert.equal(getEffectiveStatus(state, "example.com"), "native-dark");
});

test("getEffectiveStatus defaults to smart, cache false also falls through", () => {
  assert.equal(
    getEffectiveStatus(createDefaultState(), "example.com"),
    "smart",
  );
  const state = customState({
    nativeDarkCache: { "example.com": false },
  });
  assert.equal(getEffectiveStatus(state, "example.com"), "smart");
});

// buildScriptPlan

test("buildScriptPlan disabled returns null color scheme and no scripts", () => {
  const state = customState({
    globalEnabled: false,
    siteModes: { "invert.com": "invert", "off.com": "off" },
    nativeDarkCache: { "native.com": true },
  });
  assert.deepEqual(buildScriptPlan(state), {
    colorSchemeValue: null,
    scripts: [],
  });
});

test("buildScriptPlan enabled default is exact td-smart spec without excludeMatches", () => {
  assert.deepEqual(buildScriptPlan(createDefaultState()), {
    colorSchemeValue: "dark",
    scripts: [
      {
        id: "td-smart",
        matches: ["http://*/*", "https://*/*"],
        css: ["src/content/prepaint.css", "src/content/smart-dark.css"],
        js: [
          "src/shared/constants.js",
          "src/shared/color.js",
          "src/content/boot.js",
          "src/content/scanner.js",
        ],
        cssOrigin: "user",
        runAt: "document_start",
        allFrames: true,
        persistAcrossSessions: true,
      },
    ],
  });
});

test("buildScriptPlan forced smart on a cached host runs td-smart-forced instead of td-smart", () => {
  const state = customState({
    siteModes: { "forced.com": "smart" },
    nativeDarkCache: { "forced.com": true },
  });
  const plan = buildScriptPlan(state);
  assert.deepEqual(
    plan.scripts.map((script) => script.id),
    ["td-smart", "td-smart-forced"],
  );
  assert.deepEqual(plan.scripts[0].excludeMatches, ["*://forced.com/*"]);
  assert.deepEqual(plan.scripts[1].matches, ["*://forced.com/*"]);
});

test("buildScriptPlan registers td-smart-forced for smart hosts with force-flag before boot", () => {
  const state = customState({ siteModes: { "forced.com": "smart" } });
  const plan = buildScriptPlan(state);
  assert.deepEqual(plan.scripts.map((script) => script.id), [
    "td-smart",
    "td-smart-forced",
  ]);
  assert.deepEqual(plan.scripts[1], {
    id: "td-smart-forced",
    matches: ["*://forced.com/*"],
    css: ["src/content/prepaint.css", "src/content/smart-dark.css"],
    js: [
      "src/shared/constants.js",
      "src/shared/color.js",
      "src/content/force-flag.js",
      "src/content/boot.js",
      "src/content/scanner.js",
    ],
    cssOrigin: "user",
    runAt: "document_start",
    allFrames: true,
    persistAcrossSessions: true,
  });
  assert.deepEqual(plan.scripts[0].excludeMatches, ["*://forced.com/*"]);
});

test("buildScriptPlan mixed off, invert, nativeDark and forced smart", () => {
  const state = customState({
    siteModes: {
      "off.com": "off",
      "invert.com": "invert",
      "forced.com": "smart",
    },
    nativeDarkCache: {
      "native.com": true,
      "forced.com": true,
      "invert.com": true,
      "off.com": true,
    },
  });
  const plan = buildScriptPlan(state);
  assert.deepEqual(plan, {
    colorSchemeValue: "dark",
    scripts: [
      {
        id: "td-smart",
        matches: ["http://*/*", "https://*/*"],
        excludeMatches: [
          "*://forced.com/*",
          "*://invert.com/*",
          "*://native.com/*",
          "*://off.com/*",
        ],
        css: ["src/content/prepaint.css", "src/content/smart-dark.css"],
        js: [
          "src/shared/constants.js",
          "src/shared/color.js",
          "src/content/boot.js",
          "src/content/scanner.js",
        ],
        cssOrigin: "user",
        runAt: "document_start",
        allFrames: true,
        persistAcrossSessions: true,
      },
      {
        id: "td-smart-forced",
        matches: ["*://forced.com/*"],
        css: ["src/content/prepaint.css", "src/content/smart-dark.css"],
        js: [
          "src/shared/constants.js",
          "src/shared/color.js",
          "src/content/force-flag.js",
          "src/content/boot.js",
          "src/content/scanner.js",
        ],
        cssOrigin: "user",
        runAt: "document_start",
        allFrames: true,
        persistAcrossSessions: true,
      },
      {
        id: "td-invert",
        matches: ["*://invert.com/*"],
        css: ["src/content/invert-fallback.css"],
        js: ["src/shared/constants.js", "src/content/invert-boot.js"],
        cssOrigin: "user",
        runAt: "document_start",
        allFrames: false,
        persistAcrossSessions: true,
      },
    ],
  });
  const smart = plan.scripts[0];
  assert.equal(smart.excludeMatches.includes("*://forced.com/*"), true);
  const forced = plan.scripts.find(
    (script) => script.id === "td-smart-forced",
  );
  assert.deepEqual(forced.matches, ["*://forced.com/*"]);
  const invert = plan.scripts.find((script) => script.id === "td-invert");
  assert.equal(invert.css.includes("src/content/prepaint.css"), false);
  assert.equal(invert.allFrames, false);
});

test("buildScriptPlan without invert hosts registers only td-smart", () => {
  const state = customState({
    siteModes: { "off.com": "off" },
    nativeDarkCache: { "native.com": true },
  });
  const plan = buildScriptPlan(state);
  assert.deepEqual(
    plan.scripts.map((script) => script.id),
    ["td-smart"],
  );
  assert.deepEqual(plan.scripts[0].excludeMatches, [
    "*://native.com/*",
    "*://off.com/*",
  ]);
});

test("buildScriptPlan invert matches and smart excludes are sorted and unique", () => {
  const state = customState({
    siteModes: {
      "z-invert.com": "invert",
      "a-invert.com": "invert",
      "m-invert.com": "invert",
      "off.com": "off",
    },
    nativeDarkCache: { "off.com": true, "a-invert.com": true },
  });
  const plan = buildScriptPlan(state);
  const smart = plan.scripts.find((script) => script.id === "td-smart");
  const invert = plan.scripts.find((script) => script.id === "td-invert");
  assert.deepEqual(invert.matches, [
    "*://a-invert.com/*",
    "*://m-invert.com/*",
    "*://z-invert.com/*",
  ]);
  assert.deepEqual(smart.excludeMatches, [
    "*://a-invert.com/*",
    "*://m-invert.com/*",
    "*://off.com/*",
    "*://z-invert.com/*",
  ]);
});
