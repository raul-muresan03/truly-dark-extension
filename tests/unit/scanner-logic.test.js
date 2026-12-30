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

// scanner.js behavior (M5)

const colorApi = require("../../src/shared/color.js");
const tdConstants = require("../../src/shared/constants.js");

function loadCreateScannerController() {
  const scannerModule = require("../../src/content/scanner.js");
  const factory = scannerModule && scannerModule.createScannerController;
  assert.equal(
    typeof factory,
    "function",
    "src/content/scanner.js must export createScannerController",
  );
  return factory;
}

function createScannerHarness(options = {}) {
  const styles = new Map();
  const probeReads = [];
  const sent = [];
  const frames = [];
  const loadHandlers = [];
  const docListeners = {};
  const observerInstances = [];
  let currentTime = 0;
  let messageListener = null;
  let shieldCalls = 0;

  function defaultStyle(overrides) {
    const style = {
      backgroundColor: "rgba(0, 0, 0, 0)",
      color: "rgb(0, 0, 0)",
      display: "block",
      visibility: "visible",
      backgroundImage: "none",
      fill: "none",
      borderTopColor: "rgba(0, 0, 0, 0)",
      borderTopWidth: "0px",
      borderBottomWidth: "0px",
      borderLeftWidth: "0px",
      borderRightWidth: "0px",
      ...overrides,
    };
    style.getPropertyValue = function (name) {
      const camel = String(name).replace(/-([a-z])/g, (_match, chr) =>
        chr.toUpperCase(),
      );
      const value = this[camel];
      return value === undefined ? "" : value;
    };
    return style;
  }

  function collectDescendants(el, out) {
    const result = out || [];
    for (const child of el.children) {
      result.push(child);
      collectDescendants(child, result);
    }
    return result;
  }

  function makeEl(tagName, styleOverrides, extra) {
    const style = styleOverrides || {};
    const opts = extra || {};
    const el = {
      nodeType: 1,
      tagName: String(tagName).toUpperCase(),
      dataset: {},
      children: [],
      getBoundingClientRect() {
        return {
          width: opts.width !== undefined ? opts.width : 100,
          height: opts.height !== undefined ? opts.height : 100,
        };
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return collectDescendants(el);
      },
    };
    el.childNodes = el.children;
    styles.set(el, defaultStyle(style));
    return el;
  }

  function append(parent, child) {
    parent.children.push(child);
    return child;
  }

  function setStyle(el, overrides) {
    styles.set(el, { ...(styles.get(el) || defaultStyle()), ...overrides });
  }

  const isNative = Boolean(options.nativeDark);
  const rootPalette = isNative
    ? { backgroundColor: "rgb(13, 17, 23)", color: "rgb(201, 209, 217)" }
    : { backgroundColor: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)" };
  const documentElement = makeEl("HTML", {
    ...rootPalette,
    ...(options.htmlStyle || {}),
  });
  const body = makeEl("BODY", {
    ...rootPalette,
    ...(options.bodyStyle || {}),
  });
  const head = makeEl("HEAD");

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
      this.opts = null;
      this.observed = false;
      this.disconnected = false;
      observerInstances.push(this);
    }

    observe(target, opts) {
      this.target = target;
      this.opts = opts;
      this.observed = true;
    }

    disconnect() {
      this.disconnected = true;
      this.observed = false;
    }

    trigger(mutations) {
      this.callback(mutations);
    }
  }

  function requestFrame(callback) {
    frames.push(callback);
    return frames.length;
  }

  function flushFrames(maxIterations) {
    const limit = maxIterations || 10;
    for (let i = 0; i < limit && frames.length > 0; i += 1) {
      const batch = frames.splice(0, frames.length);
      for (const callback of batch) {
        callback(currentTime);
      }
    }
  }

  const win = {
    getComputedStyle(el) {
      probeReads.push(documentElement.dataset.tdProbe);
      return styles.get(el) || defaultStyle();
    },
    location: { hostname: options.hostname || "example.com" },
    performance: {
      now() {
        return currentTime;
      },
    },
    addEventListener(type, fn) {
      if (type === "load") loadHandlers.push(fn);
    },
    requestAnimationFrame: requestFrame,
    requestIdleCallback(callback) {
      frames.push(() =>
        callback({ didTimeout: false, timeRemaining: () => 50 }),
      );
      return frames.length;
    },
    MutationObserver: FakeMutationObserver,
    NodeFilter: { SHOW_ELEMENT: 1 },
  };
  win.top = options.iframe ? {} : win;

  const doc = {
    documentElement,
    body,
    head,
    readyState: options.readyState || "complete",
    querySelector() {
      return null;
    },
    createTreeWalker: undefined,
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
  };

  const browserApi = {
    runtime: {
      sendMessage(msg) {
        sent.push(msg);
        return Promise.resolve({ ok: true });
      },
      onMessage: {
        addListener(fn) {
          messageListener = fn;
        },
      },
    },
  };

  function createController() {
    const createScannerController = loadCreateScannerController();
    return createScannerController({
      doc,
      win,
      browserApi,
      colorApi,
      constants: tdConstants,
      releaseShield() {
        shieldCalls += 1;
      },
      now() {
        return currentTime;
      },
      requestFrame,
      MutationObserverCtor: FakeMutationObserver,
    });
  }

  return {
    doc,
    win,
    body,
    documentElement,
    browserApi,
    sent,
    probeReads,
    observerInstances,
    loadHandlers,
    docListeners,
    makeEl,
    append,
    setStyle,
    flushFrames,
    createController,
    getMessageListener() {
      return messageListener;
    },
    advanceTime(ms) {
      currentTime += ms;
    },
    get shieldCalls() {
      return shieldCalls;
    },
  };
}

test("scanner M5: probeNativeDark sets tdProbe before every read, deletes it before return, true for dark and false for white", () => {
  const dark = createScannerHarness({ nativeDark: true });
  const darkController = dark.createController();
  dark.probeReads.length = 0;
  assert.equal(darkController.probeNativeDark(), true);
  assert.ok(dark.probeReads.length >= 1);
  assert.ok(
    dark.probeReads.every((value) => value === "1"),
    JSON.stringify(dark.probeReads),
  );
  assert.equal(dark.documentElement.dataset.tdProbe, undefined);

  const light = createScannerHarness({ nativeDark: false });
  const lightController = light.createController();
  light.probeReads.length = 0;
  assert.equal(lightController.probeNativeDark(), false);
  assert.ok(light.probeReads.length >= 1);
  assert.ok(
    light.probeReads.every((value) => value === "1"),
    JSON.stringify(light.probeReads),
  );
  assert.equal(light.documentElement.dataset.tdProbe, undefined);
});

test("scanner M5: native-dark top frame disables, releases shield once, sends CACHE_NATIVE_DARK, never starts observer", () => {
  const harness = createScannerHarness({ nativeDark: true });
  const controller = harness.createController();
  controller.start();
  assert.equal(harness.documentElement.dataset.tdDisabled, "1");
  assert.equal(harness.shieldCalls, 1);
  assert.deepEqual(harness.sent, [
    { type: "CACHE_NATIVE_DARK", hostname: "example.com" },
  ]);
  assert.ok(
    harness.observerInstances.length === 0 ||
      harness.observerInstances.every((observer) => !observer.observed),
  );
});

test("scanner M5: native-dark iframe disables locally and releases shield but never sends CACHE_NATIVE_DARK", () => {
  const harness = createScannerHarness({ nativeDark: true, iframe: true });
  const controller = harness.createController();
  controller.start();
  assert.equal(harness.documentElement.dataset.tdDisabled, "1");
  assert.ok(harness.shieldCalls >= 1);
  assert.deepEqual(harness.sent, []);
});

test("scanner M5: light site tags white div, preserves blue button and IMG, releases shield, observes childList/subtree only", () => {
  const harness = createScannerHarness({ nativeDark: false });
  const whiteDiv = harness.append(
    harness.body,
    harness.makeEl("DIV", {
      backgroundColor: "rgb(255, 255, 255)",
      color: "rgb(0, 0, 0)",
      borderTopColor: "rgb(229, 231, 235)",
      borderTopWidth: "1px",
      borderBottomWidth: "1px",
      borderLeftWidth: "1px",
      borderRightWidth: "1px",
    }),
  );
  const blueButton = harness.append(
    harness.body,
    harness.makeEl("BUTTON", {
      backgroundColor: "rgb(37, 99, 235)",
      color: "rgb(255, 255, 255)",
    }),
  );
  const img = harness.append(
    harness.body,
    harness.makeEl("IMG", {
      backgroundColor: "rgb(255, 255, 255)",
      color: "rgb(0, 0, 0)",
    }),
  );

  const controller = harness.createController();
  controller.start();
  harness.flushFrames();

  assert.equal(whiteDiv.dataset.tdSurface, "base");
  assert.equal(whiteDiv.dataset.tdText, "primary");
  assert.equal(whiteDiv.dataset.tdBorder, "subtle");
  assert.equal(blueButton.dataset.tdSurface, undefined);
  assert.deepEqual(img.dataset, {});
  assert.ok(harness.shieldCalls >= 1);

  const observer = harness.observerInstances.find((item) => item.observed);
  assert.ok(observer, "MutationObserver must be observing");
  assert.equal(observer.target, harness.body);
  assert.equal(observer.opts.childList, true);
  assert.equal(observer.opts.subtree, true);
  assert.ok(!observer.opts.attributes);
});

test("scanner M5: TD_DISABLE_LIVE replies { ok: true }, disables, and disconnects observer", async () => {
  const harness = createScannerHarness({ nativeDark: false });
  harness.append(
    harness.body,
    harness.makeEl("DIV", {
      backgroundColor: "rgb(255, 255, 255)",
      color: "rgb(0, 0, 0)",
    }),
  );
  const controller = harness.createController();
  controller.start();

  const listener = harness.getMessageListener();
  assert.equal(typeof listener, "function");
  const result = await listener({ type: "TD_DISABLE_LIVE" });
  assert.deepEqual(result, { ok: true });
  assert.equal(harness.documentElement.dataset.tdDisabled, "1");

  const observer =
    harness.observerInstances[harness.observerInstances.length - 1];
  assert.ok(observer, "MutationObserver must have been created");
  assert.equal(observer.disconnected, true);
});

test("scanner M5: mutation batch tags newly added white element after frame drain", () => {
  const harness = createScannerHarness({ nativeDark: false });
  harness.append(
    harness.body,
    harness.makeEl("DIV", {
      backgroundColor: "rgb(255, 255, 255)",
      color: "rgb(0, 0, 0)",
    }),
  );
  const controller = harness.createController();
  controller.start();
  harness.flushFrames();

  const observer =
    harness.observerInstances[harness.observerInstances.length - 1];
  assert.ok(observer && observer.observed, "observer must be running");

  const newWhiteDiv = harness.makeEl("DIV", {
    backgroundColor: "rgb(255, 255, 255)",
    color: "rgb(0, 0, 0)",
  });
  harness.append(harness.body, newWhiteDiv);
  observer.trigger([
    { type: "childList", target: harness.body, addedNodes: [newWhiteDiv] },
  ]);
  harness.flushFrames(5);

  assert.equal(newWhiteDiv.dataset.tdSurface, "base");
});

// Runtime review fixes: forced smart, colored small SVGs, delayed-dark fixture

test("scanner runtime-fix: tdForce=1 skips native-dark probe on initial pass and on load", () => {
  const harness = createScannerHarness({ nativeDark: true });
  const whiteDiv = harness.append(
    harness.body,
    harness.makeEl("DIV", {
      backgroundColor: "rgb(255, 255, 255)",
      color: "rgb(0, 0, 0)",
    }),
  );
  harness.documentElement.dataset.tdForce = "1";

  const controller = harness.createController();
  controller.start();
  harness.flushFrames();

  assert.equal(harness.documentElement.dataset.tdDisabled, undefined);
  assert.deepEqual(harness.sent, []);
  assert.ok(
    harness.probeReads.every((value) => value !== "1"),
    "probe must never run under tdForce",
  );
  assert.equal(whiteDiv.dataset.tdSurface, "base");
  assert.ok(harness.shieldCalls >= 1);

  assert.equal(harness.loadHandlers.length, 1);
  harness.loadHandlers[0]();
  harness.flushFrames();
  assert.equal(harness.documentElement.dataset.tdDisabled, undefined);
  assert.deepEqual(harness.sent, []);
});

test("scanner runtime-fix: small black svg with black path gets tdSvg light", () => {
  const harness = createScannerHarness({ nativeDark: false });
  const svg = harness.append(
    harness.body,
    harness.makeEl("SVG", { fill: "rgb(0, 0, 0)" }, { width: 24, height: 24 }),
  );
  harness.append(svg, harness.makeEl("PATH", { fill: "rgb(0, 0, 0)" }));

  const controller = harness.createController();
  controller.start();
  harness.flushFrames();

  assert.equal(svg.dataset.tdSvg, "light");
});

test("scanner runtime-fix: small colored svg stays untouched even when svg fill computes black", () => {
  const harness = createScannerHarness({ nativeDark: false });
  const svg = harness.append(
    harness.body,
    harness.makeEl("SVG", { fill: "rgb(0, 0, 0)" }, { width: 24, height: 24 }),
  );
  harness.append(svg, harness.makeEl("PATH", { fill: "rgb(220, 38, 38)" }));

  const controller = harness.createController();
  controller.start();
  harness.flushFrames();

  assert.equal(svg.dataset.tdSvg, undefined);
});

test("delayed-dark-css fixture puts inline style before slow stylesheet link", () => {
  const server = readSrc("tests/fixtures/server.js");
  const styleIdx = server.indexOf(
    "<style>html,body{background:#ffffff;color:#000000;}</style>",
  );
  const linkIdx = server.indexOf(
    '<link rel="stylesheet" href="/slow-dark.css">',
  );
  assert.ok(styleIdx >= 0, "inline style present");
  assert.ok(linkIdx >= 0, "stylesheet link present");
  assert.ok(
    styleIdx < linkIdx,
    "inline style must come before delayed stylesheet so the late sheet wins",
  );
});
