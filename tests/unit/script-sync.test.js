"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createSyncController } = require("../../src/background/script-sync.js");
const { STORAGE_KEY } = require("../../src/shared/constants.js");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createFakeBrowser() {
  const store = {};
  const registered = new Map();
  const calls = {
    storageGet: [],
    storageSet: [],
    register: [],
    unregister: [],
    colorSchemeSet: [],
    colorSchemeClear: [],
    sendMessage: [],
    reload: [],
  };
  let tabsThrow = false;

  const browser = {
    storage: {
      local: {
        async get(key) {
          calls.storageGet.push(key);
          if (typeof key === "string") {
            return Object.prototype.hasOwnProperty.call(store, key)
              ? { [key]: clone(store[key]) }
              : {};
          }
          if (Array.isArray(key)) {
            const result = {};
            for (const k of key) {
              if (Object.prototype.hasOwnProperty.call(store, k)) {
                result[k] = clone(store[k]);
              }
            }
            return result;
          }
          return clone(store);
        },
        async set(value) {
          calls.storageSet.push(clone(value));
          for (const [key, val] of Object.entries(value)) {
            store[key] = clone(val);
          }
        },
      },
    },
    scripting: {
      async getRegisteredContentScripts() {
        return [...registered.values()].map((spec) => clone(spec));
      },
      async registerContentScripts(specs) {
        calls.register.push(clone(specs));
        for (const spec of specs) {
          if (registered.has(spec.id)) {
            throw new Error(`Duplicate script ID: ${spec.id}`);
          }
        }
        for (const spec of specs) {
          registered.set(spec.id, clone(spec));
        }
      },
      async unregisterContentScripts({ ids }) {
        calls.unregister.push([...ids]);
        for (const id of ids) {
          registered.delete(id);
        }
      },
    },
    browserSettings: {
      overrideContentColorScheme: {
        async set(arg) {
          calls.colorSchemeSet.push(clone(arg));
        },
        async clear(arg) {
          calls.colorSchemeClear.push(clone(arg));
        },
      },
    },
    tabs: {
      async sendMessage(tabId, message) {
        calls.sendMessage.push({ tabId, message: clone(message) });
        if (tabsThrow) throw new Error("No receiving end");
      },
      async reload(tabId) {
        calls.reload.push(tabId);
        if (tabsThrow) throw new Error("No tab");
      },
    },
  };

  return {
    browser,
    store,
    registered,
    calls,
    setTabsThrow(value) {
      tabsThrow = value;
    },
    getScript(id) {
      return registered.get(id);
    },
    excludes(id = "td-smart") {
      const spec = registered.get(id);
      return spec && Array.isArray(spec.excludeMatches)
        ? spec.excludeMatches
        : [];
    },
  };
}

async function setupSynced() {
  const fake = createFakeBrowser();
  const controller = createSyncController(fake.browser);
  await controller.syncFromStorage();
  return { fake, controller };
}

test("syncFromStorage registers td-smart and sets dark color scheme", async () => {
  const { fake } = await setupSynced();

  const smart = fake.getScript("td-smart");
  assert.ok(smart, "td-smart should be registered");
  assert.equal(smart.cssOrigin, "user");
  assert.equal(smart.runAt, "document_start");
  assert.equal(smart.persistAcrossSessions, true);
  assert.equal(smart.allFrames, true);
  assert.deepEqual(smart.matches, ["http://*/*", "https://*/*"]);
  assert.deepEqual(smart.css, [
    "src/content/prepaint.css",
    "src/content/smart-dark.css",
  ]);
  assert.equal(fake.getScript("td-invert"), undefined);
  assert.deepEqual(fake.calls.colorSchemeSet, [{ value: "dark" }]);
  assert.deepEqual(fake.calls.colorSchemeClear, []);
  assert.deepEqual(fake.calls.unregister, []);
});

test("loadState defaults on empty storage and saveState round-trips", async () => {
  const fake = createFakeBrowser();
  const controller = createSyncController(fake.browser);

  assert.deepEqual(await controller.loadState(), {
    version: 1,
    globalEnabled: true,
    siteModes: {},
    nativeDarkCache: {},
  });

  const state = {
    version: 1,
    globalEnabled: false,
    siteModes: { "example.com": "off" },
    nativeDarkCache: { "github.com": true },
  };
  await controller.saveState(state);
  assert.deepEqual(fake.store[STORAGE_KEY], state);
  assert.deepEqual(await controller.loadState(), state);
});

test("SET_GLOBAL_ENABLED(false) unregisters, clears override, disables live", async () => {
  const { fake, controller } = await setupSynced();

  const response = await controller.handleMessage({
    type: "SET_GLOBAL_ENABLED",
    enabled: false,
    tabId: 42,
  });

  assert.deepEqual(response, { ok: true, globalEnabled: false });
  assert.equal(fake.getScript("td-smart"), undefined);
  assert.equal(fake.registered.size, 0);
  assert.deepEqual(fake.calls.colorSchemeClear, [{}]);
  assert.deepEqual(fake.calls.sendMessage, [
    { tabId: 42, message: { type: "TD_DISABLE_LIVE" } },
  ]);
  assert.deepEqual(fake.calls.reload, []);
  assert.equal(fake.store[STORAGE_KEY].globalEnabled, false);
});

test("SET_GLOBAL_ENABLED(true) reloads tab and sets dark", async () => {
  const { fake, controller } = await setupSynced();
  await controller.handleMessage({
    type: "SET_GLOBAL_ENABLED",
    enabled: false,
    tabId: null,
  });

  const response = await controller.handleMessage({
    type: "SET_GLOBAL_ENABLED",
    enabled: true,
    tabId: 5,
  });

  assert.deepEqual(response, { ok: true, globalEnabled: true });
  assert.ok(fake.getScript("td-smart"), "td-smart should be re-registered");
  assert.deepEqual(fake.calls.colorSchemeSet.at(-1), { value: "dark" });
  assert.deepEqual(fake.calls.reload, [5]);
  assert.deepEqual(fake.calls.sendMessage, []);
  assert.equal(fake.store[STORAGE_KEY].globalEnabled, true);
});

test("SET_SITE_MODE off excludes host from td-smart and disables live", async () => {
  const { fake, controller } = await setupSynced();

  const response = await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "example.com",
    mode: "off",
    tabId: 7,
  });

  assert.deepEqual(response, {
    ok: true,
    hostname: "example.com",
    mode: "off",
  });
  assert.ok(fake.excludes().includes("*://example.com/*"));
  assert.deepEqual(fake.calls.sendMessage, [
    { tabId: 7, message: { type: "TD_DISABLE_LIVE" } },
  ]);
  assert.deepEqual(fake.calls.reload, []);
  assert.equal(fake.store[STORAGE_KEY].siteModes["example.com"], "off");
});

test("SET_SITE_MODE invert registers td-invert without prepaint and reloads", async () => {
  const { fake, controller } = await setupSynced();

  const response = await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "docs.com",
    mode: "invert",
    tabId: 9,
  });

  assert.deepEqual(response, {
    ok: true,
    hostname: "docs.com",
    mode: "invert",
  });
  assert.ok(fake.excludes().includes("*://docs.com/*"));

  const invert = fake.getScript("td-invert");
  assert.ok(invert, "td-invert should be registered");
  assert.deepEqual(invert.matches, ["*://docs.com/*"]);
  assert.equal(invert.allFrames, false);
  assert.equal(invert.cssOrigin, "user");
  assert.equal(invert.runAt, "document_start");
  assert.equal(invert.persistAcrossSessions, true);
  assert.deepEqual(invert.css, ["src/content/invert-fallback.css"]);
  assert.ok(!invert.css.includes("src/content/prepaint.css"));

  assert.deepEqual(fake.calls.reload, [9]);
  assert.deepEqual(fake.calls.sendMessage, []);
});

test("GET_POPUP_STATE returns PLAN shape for a valid hostname", async () => {
  const { controller } = await setupSynced();

  const response = await controller.handleMessage({
    type: "GET_POPUP_STATE",
    hostname: "example.com",
  });

  assert.deepEqual(response, {
    ok: true,
    globalEnabled: true,
    hostname: "example.com",
    mode: "auto",
    isCachedNativeDark: false,
    effectiveStatus: "smart",
  });
});

test("GET_POPUP_STATE with null hostname reports unsupported-url", async () => {
  const { controller } = await setupSynced();

  const response = await controller.handleMessage({
    type: "GET_POPUP_STATE",
    hostname: null,
  });

  assert.deepEqual(response, {
    ok: true,
    globalEnabled: true,
    hostname: null,
    mode: "auto",
    isCachedNativeDark: false,
    effectiveStatus: "unsupported-url",
  });
});

test("GET_POPUP_STATE reflects off mode after SET_SITE_MODE", async () => {
  const { controller } = await setupSynced();
  await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "example.com",
    mode: "off",
    tabId: 7,
  });

  const response = await controller.handleMessage({
    type: "GET_POPUP_STATE",
    hostname: "example.com",
  });

  assert.deepEqual(response, {
    ok: true,
    globalEnabled: true,
    hostname: "example.com",
    mode: "off",
    isCachedNativeDark: false,
    effectiveStatus: "off",
  });
});

test("CACHE_NATIVE_DARK excludes once and second call does not re-register", async () => {
  const { fake, controller } = await setupSynced();

  const first = await controller.handleMessage({
    type: "CACHE_NATIVE_DARK",
    hostname: "github.com",
  });
  assert.deepEqual(first, { ok: true, cached: true });
  assert.equal(
    fake.excludes().filter((pattern) => pattern === "*://github.com/*").length,
    1,
  );
  const registerCount = fake.calls.register.length;

  const second = await controller.handleMessage({
    type: "CACHE_NATIVE_DARK",
    hostname: "github.com",
  });
  assert.deepEqual(second, { ok: true, cached: false });
  assert.equal(fake.calls.register.length, registerCount);
  assert.equal(
    fake.excludes().filter((pattern) => pattern === "*://github.com/*").length,
    1,
  );
});

test("CLEAR_NATIVE_CACHE removes exclusion and reloads tab", async () => {
  const { fake, controller } = await setupSynced();
  await controller.handleMessage({
    type: "CACHE_NATIVE_DARK",
    hostname: "github.com",
  });
  assert.ok(fake.excludes().includes("*://github.com/*"));

  const response = await controller.handleMessage({
    type: "CLEAR_NATIVE_CACHE",
    hostname: "github.com",
    tabId: 11,
  });

  assert.deepEqual(response, { ok: true });
  assert.ok(!fake.excludes().includes("*://github.com/*"));
  assert.deepEqual(fake.calls.reload, [11]);
  assert.deepEqual(fake.store[STORAGE_KEY].nativeDarkCache, {});
});

test("concurrent SET_SITE_MODE calls serialize without duplicate script ID", async () => {
  const { fake, controller } = await setupSynced();

  const [first, second] = await Promise.all([
    controller.handleMessage({
      type: "SET_SITE_MODE",
      hostname: "a.com",
      mode: "off",
      tabId: 1,
    }),
    controller.handleMessage({
      type: "SET_SITE_MODE",
      hostname: "b.com",
      mode: "invert",
      tabId: 2,
    }),
  ]);

  assert.deepEqual(first, { ok: true, hostname: "a.com", mode: "off" });
  assert.deepEqual(second, { ok: true, hostname: "b.com", mode: "invert" });
  assert.ok(
    fake.getScript("td-smart"),
    "td-smart should remain registered after concurrent syncs",
  );
  assert.deepEqual(fake.store[STORAGE_KEY].siteModes, {
    "a.com": "off",
    "b.com": "invert",
  });
  assert.ok(fake.excludes().includes("*://a.com/*"));
  assert.ok(fake.excludes().includes("*://b.com/*"));
  assert.deepEqual(fake.getScript("td-invert").matches, ["*://b.com/*"]);
});

test("concurrent CACHE_NATIVE_DARK calls both persist", async () => {
  const { fake, controller } = await setupSynced();

  const [first, second] = await Promise.all([
    controller.handleMessage({
      type: "CACHE_NATIVE_DARK",
      hostname: "github.com",
    }),
    controller.handleMessage({
      type: "CACHE_NATIVE_DARK",
      hostname: "youtube.com",
    }),
  ]);

  assert.deepEqual(first, { ok: true, cached: true });
  assert.deepEqual(second, { ok: true, cached: true });
  assert.deepEqual(fake.store[STORAGE_KEY].nativeDarkCache, {
    "github.com": true,
    "youtube.com": true,
  });
  assert.ok(fake.excludes().includes("*://github.com/*"));
  assert.ok(fake.excludes().includes("*://youtube.com/*"));
});

test("SET_SITE_MODE smart registers td-smart-forced with force-flag and excludes host from td-smart", async () => {
  const { fake, controller } = await setupSynced();

  const response = await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "forced.com",
    mode: "smart",
    tabId: 4,
  });

  assert.deepEqual(response, {
    ok: true,
    hostname: "forced.com",
    mode: "smart",
  });

  const forced = fake.getScript("td-smart-forced");
  assert.ok(forced, "td-smart-forced should be registered");
  assert.deepEqual(forced.matches, ["*://forced.com/*"]);
  assert.equal(forced.cssOrigin, "user");
  assert.equal(forced.runAt, "document_start");
  assert.equal(forced.allFrames, true);
  assert.equal(forced.persistAcrossSessions, true);
  assert.deepEqual(forced.css, [
    "src/content/prepaint.css",
    "src/content/smart-dark.css",
  ]);
  assert.ok(forced.js.includes("src/content/force-flag.js"));
  assert.ok(
    forced.js.indexOf("src/content/force-flag.js") <
      forced.js.indexOf("src/content/boot.js"),
    "force-flag.js must load before boot.js",
  );
  assert.ok(fake.excludes().includes("*://forced.com/*"));
  assert.deepEqual(fake.calls.reload, [4]);
  assert.deepEqual(fake.calls.sendMessage, []);
});

test("unknown message type returns error shape", async () => {
  const { controller } = await setupSynced();

  const response = await controller.handleMessage({ type: "NOPE" });

  assert.deepEqual(response, { ok: false, error: "Unknown message type" });
});

test("notifyTabAfterChange ignores non-number tabId and tab errors", async () => {
  const fake = createFakeBrowser();
  const controller = createSyncController(fake.browser);

  await controller.notifyTabAfterChange(null, "reload");
  await controller.notifyTabAfterChange("7", "disable");
  assert.deepEqual(fake.calls.reload, []);
  assert.deepEqual(fake.calls.sendMessage, []);

  fake.setTabsThrow(true);
  await controller.notifyTabAfterChange(3, "disable");
  await controller.notifyTabAfterChange(3, "reload");
  assert.deepEqual(fake.calls.sendMessage, [
    { tabId: 3, message: { type: "TD_DISABLE_LIVE" } },
  ]);
  assert.deepEqual(fake.calls.reload, [3]);
});

test("syncFromStorage skips unregister/register when persisted scripts already match storage", async () => {
  const { fake, controller } = await setupSynced();
  await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "off.com",
    mode: "off",
    tabId: null,
  });
  await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "forced.com",
    mode: "smart",
    tabId: null,
  });
  await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "docs.com",
    mode: "invert",
    tabId: null,
  });

  const unregisterBefore = fake.calls.unregister.length;
  const registerBefore = fake.calls.register.length;
  const colorSetBefore = fake.calls.colorSchemeSet.length;

  // Simulates browser restart with persistAcrossSessions scripts still intact
  const restarted = createSyncController(fake.browser);
  const loaded = await restarted.syncFromStorage();

  assert.equal(loaded.siteModes["off.com"], "off");
  assert.equal(loaded.siteModes["forced.com"], "smart");
  assert.equal(loaded.siteModes["docs.com"], "invert");
  assert.equal(fake.calls.unregister.length, unregisterBefore);
  assert.equal(fake.calls.register.length, registerBefore);
  assert.equal(fake.calls.colorSchemeSet.length, colorSetBefore + 1);
});

test("syncFromStorage repairs persisted scripts when they drift from storage", async () => {
  const { fake, controller } = await setupSynced();
  await controller.handleMessage({
    type: "SET_SITE_MODE",
    hostname: "off.com",
    mode: "off",
    tabId: null,
  });

  // Simulate drifted registration (e.g. after extension update cleared scripts)
  fake.registered.clear();
  const registerBefore = fake.calls.register.length;

  const restarted = createSyncController(fake.browser);
  await restarted.syncFromStorage();

  assert.equal(fake.calls.register.length, registerBefore + 1);
  assert.ok(fake.excludes().includes("*://off.com/*"));
});
