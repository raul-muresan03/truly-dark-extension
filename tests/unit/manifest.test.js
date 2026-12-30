"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const rootDir = path.join(__dirname, "..", "..");

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, rel), "utf8"));
}

test("manifest.json parses and is MV3 with correct gecko settings", () => {
  const manifest = readJson("manifest.json");
  assert.equal(manifest.manifest_version, 3);
  assert.equal(
    manifest.browser_specific_settings.gecko.id,
    "truly-dark@raul-muresan03.github.io",
  );
  assert.equal(
    manifest.browser_specific_settings.gecko.strict_min_version,
    "140.0",
  );
  assert.deepEqual(
    manifest.browser_specific_settings.gecko.data_collection_permissions
      .required,
    ["none"],
  );
});

test("manifest permissions and host_permissions", () => {
  const manifest = readJson("manifest.json");
  for (const perm of ["storage", "scripting", "tabs", "browserSettings"]) {
    assert.ok(manifest.permissions.includes(perm), perm);
  }
  assert.ok(manifest.host_permissions.includes("http://*/*"));
  assert.ok(manifest.host_permissions.includes("https://*/*"));
});

test("manifest background scripts exact, no static content_scripts, popup", () => {
  const manifest = readJson("manifest.json");
  assert.deepEqual(manifest.background.scripts, [
    "src/shared/constants.js",
    "src/shared/state.js",
    "src/background/script-sync.js",
    "src/background/index.js",
  ]);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.action.default_popup, "src/popup/popup.html");
});

test("manifest icons point to existing icon.svg", () => {
  const manifest = readJson("manifest.json");
  assert.equal(manifest.icons["48"], "icons/icon.svg");
  assert.equal(manifest.icons["96"], "icons/icon.svg");
  assert.ok(fs.existsSync(path.join(rootDir, "icons/icon.svg")));
});

test("constants.js exports exact values via require", () => {
  const constants = require("../../src/shared/constants.js");
  assert.equal(constants.STORAGE_KEY, "tdState");
  assert.equal(constants.STATE_VERSION, 1);
  assert.equal(constants.MAX_NATIVE_CACHE_ENTRIES, 500);
  assert.equal(constants.SHIELD_TIMEOUT_MS, 150);
  assert.equal(constants.SCAN_BUDGET_MS, 25);
  assert.equal(constants.MUTATION_BATCH_SIZE, 150);
  assert.deepEqual({ ...constants.SITE_MODES }, {
    AUTO: "auto",
    SMART: "smart",
    INVERT: "invert",
    OFF: "off",
  });
  assert.deepEqual({ ...constants.SCRIPT_IDS }, {
    SMART: "td-smart",
    SMART_FORCED: "td-smart-forced",
    INVERT: "td-invert",
  });
  assert.deepEqual({ ...constants.MESSAGE_TYPES }, {
    GET_POPUP_STATE: "GET_POPUP_STATE",
    SET_GLOBAL_ENABLED: "SET_GLOBAL_ENABLED",
    SET_SITE_MODE: "SET_SITE_MODE",
    CACHE_NATIVE_DARK: "CACHE_NATIVE_DARK",
    CLEAR_NATIVE_CACHE: "CLEAR_NATIVE_CACHE",
    TD_DISABLE_LIVE: "TD_DISABLE_LIVE",
  });
  assert.ok(Object.isFrozen(constants.SITE_MODES));
  assert.ok(Object.isFrozen(constants.SCRIPT_IDS));
  assert.ok(Object.isFrozen(constants.MESSAGE_TYPES));
});

test("popup files exist and html loads classic scripts in order without modules", () => {
  for (const rel of [
    "src/popup/popup.html",
    "src/popup/popup.css",
    "src/popup/popup.js",
  ]) {
    assert.ok(fs.existsSync(path.join(rootDir, rel)), rel);
  }
  const html = fs.readFileSync(
    path.join(rootDir, "src/popup/popup.html"),
    "utf8",
  );
  const constantsIdx = html.indexOf('src="../shared/constants.js"');
  const stateIdx = html.indexOf('src="../shared/state.js"');
  const popupIdx = html.indexOf('src="popup.js"');
  assert.ok(constantsIdx >= 0, "constants.js script");
  assert.ok(stateIdx > constantsIdx, "state.js after constants.js");
  assert.ok(popupIdx > stateIdx, "popup.js after state.js");
  assert.ok(!html.includes('type="module"'));
  assert.ok(html.includes('id="global-toggle"'));
  assert.ok(html.includes('id="site-host"'));
  assert.ok(html.includes('id="site-status"'));
});
