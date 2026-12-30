"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const rootDir = path.join(__dirname, "..", "..");

function readSrc(rel) {
  return fs.readFileSync(path.join(rootDir, rel), "utf8");
}

// CSS invariants (M4)

test("prepaint.css paints black root/body and shields body while probing is off", () => {
  const css = readSrc("src/content/prepaint.css");
  assert.ok(
    css.includes(':root:not([data-td-disabled="1"]):not([data-td-probe="1"])'),
  );
  assert.ok(css.includes("background-color: #000000 !important"));
  assert.ok(css.includes(':root[data-td-shield="1"]:not([data-td-disabled="1"]) body'));
  assert.ok(css.includes("opacity: 0 !important"));
});

test("smart-dark.css never inverts :root/html/body (Smart Mode invariant)", () => {
  const css = readSrc("src/content/smart-dark.css");
  assert.ok(!css.includes("filter: invert(1)"));
  const rootBlocks = css.match(/:root[^{]*\{[^}]*\}/g) || [];
  for (const block of rootBlocks) {
    assert.ok(!/filter\s*:\s*invert\(1\)/.test(block), block);
  }
  assert.ok(css.includes('[data-td-surface="base"]'));
  assert.ok(css.includes("background-color: #000000 !important"));
});

test("invert-fallback.css uses white root background so inversion yields black", () => {
  const css = readSrc("src/content/invert-fallback.css");
  assert.ok(css.includes("background-color: #ffffff !important"));
  assert.ok(css.includes("filter: invert(1) hue-rotate(180deg) !important"));
});

// boot.js shield lifecycle (M4)

function runBoot() {
  const timers = [];
  const cleared = [];
  const documentElement = { dataset: {} };
  const context = {
    document: { documentElement },
    TrulyDark: { SHIELD_TIMEOUT_MS: 150 },
    setTimeout(fn, delay) {
      const id = timers.length + 1;
      timers.push({ id, fn, delay });
      return id;
    },
    clearTimeout(id) {
      cleared.push(id);
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readSrc("src/content/boot.js"), context);
  return { context, documentElement, timers, cleared };
}

test("boot.js sets tdShield synchronously with 150ms fail-safe on load", () => {
  const { documentElement, timers } = runBoot();
  assert.equal(documentElement.dataset.tdShield, "1");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 150);
});

test("boot.js releaseShield removes shield, clears timer, and is idempotent", () => {
  const { context, documentElement, timers, cleared } = runBoot();
  assert.equal(typeof context.TrulyDarkBoot.releaseShield, "function");
  context.TrulyDarkBoot.releaseShield();
  assert.equal(documentElement.dataset.tdShield, undefined);
  assert.deepEqual(cleared, [timers[0].id]);
  context.TrulyDarkBoot.releaseShield();
  assert.equal(documentElement.dataset.tdShield, undefined);
  assert.deepEqual(cleared, [timers[0].id]);
});

test("boot.js fail-safe timer releases the shield when it fires", () => {
  const { documentElement, timers } = runBoot();
  timers[0].fn();
  assert.equal(documentElement.dataset.tdShield, undefined);
});
