(function (root) {
  "use strict";

  const SKIP_TAGS = new Set([
    "HTML",
    "HEAD",
    "SCRIPT",
    "STYLE",
    "LINK",
    "META",
    "NOSCRIPT",
    "BR",
    "HR",
    "WBR",
  ]);

  function createScannerController(deps) {
    const doc = deps.doc;
    const win = deps.win;
    const browserApi = deps.browserApi;
    const colorApi = deps.colorApi;
    const constants = deps.constants || {};
    const scanBudgetMs = constants.SCAN_BUDGET_MS || 25;
    const batchSize = constants.MUTATION_BATCH_SIZE || 150;

    const nowFn =
      typeof deps.now === "function"
        ? deps.now
        : function () {
            return win.performance &&
              typeof win.performance.now === "function"
              ? win.performance.now()
              : Date.now();
          };
    const requestFrameFn =
      typeof deps.requestFrame === "function"
        ? deps.requestFrame
        : function (cb) {
            return typeof win.requestAnimationFrame === "function"
              ? win.requestAnimationFrame(cb)
              : setTimeout(cb, 16);
          };
    const ObserverCtor =
      deps.MutationObserverCtor ||
      win.MutationObserver ||
      (typeof MutationObserver !== "undefined" ? MutationObserver : null);

    function callReleaseShield() {
      if (typeof deps.releaseShield === "function") {
        deps.releaseShield();
      } else if (
        typeof globalThis !== "undefined" &&
        globalThis.TrulyDarkBoot &&
        typeof globalThis.TrulyDarkBoot.releaseShield === "function"
      ) {
        globalThis.TrulyDarkBoot.releaseShield();
      }
    }

    const scanned = new WeakSet();
    const pendingQueue = [];
    let observer = null;
    let disabled = false;
    let started = false;
    let drainScheduled = false;

    function isForcedSmart() {
      return Boolean(
        doc.documentElement && doc.documentElement.dataset.tdForce === "1",
      );
    }

    function isDarkMonochromeColor(cssColor) {
      const parsed = colorApi.parseCssColor(cssColor);
      if (!parsed || parsed.a < 0.3) return false;
      const lum = colorApi.relativeLuminance(parsed.r, parsed.g, parsed.b);
      const sat = colorApi.rgbToHsl(parsed.r, parsed.g, parsed.b).s;
      return lum < 0.15 && sat < 0.3;
    }

    // Firefox reports computed fill on <svg> as black even when child
    // shapes carry their own colors. Trust visible child shapes instead.
    function resolveSmallSvgShapeColor(svgEl) {
      if (
        typeof colorApi.parseCssColor !== "function" ||
        typeof svgEl.querySelectorAll !== "function"
      ) {
        return null;
      }
      let shapes;
      try {
        shapes = Array.from(
          svgEl.querySelectorAll(
            "path, circle, rect, polygon, polyline, line, ellipse",
          ),
        );
      } catch (e) {
        return null;
      }
      const visibleColors = [];
      for (const shape of shapes) {
        let shapeStyle = null;
        try {
          shapeStyle = win.getComputedStyle(shape);
        } catch (e) {
          continue;
        }
        if (
          !shapeStyle ||
          shapeStyle.display === "none" ||
          shapeStyle.visibility === "hidden"
        ) {
          continue;
        }
        const raw =
          shapeStyle.fill && shapeStyle.fill !== "none"
            ? shapeStyle.fill
            : shapeStyle.stroke && shapeStyle.stroke !== "none"
              ? shapeStyle.stroke
              : null;
        if (raw) visibleColors.push(raw);
      }
      if (visibleColors.length === 0) return null;
      const blocker = visibleColors.find(
        (cssColor) => !isDarkMonochromeColor(cssColor),
      );
      return blocker !== undefined ? blocker : visibleColors[0];
    }

    function probeNativeDark() {
      const rootEl = doc.documentElement;
      let htmlBg = "";
      let bodyBg = "";
      let bodyColor = "";
      rootEl.dataset.tdProbe = "1";
      try {
        htmlBg = win.getComputedStyle(rootEl).backgroundColor || "";
        if (doc.body) {
          const bodyStyle = win.getComputedStyle(doc.body);
          bodyBg = bodyStyle.backgroundColor || "";
          bodyColor = bodyStyle.color || "";
        }
      } finally {
        delete rootEl.dataset.tdProbe;
      }

      let metaColorScheme = "";
      try {
        const meta =
          typeof doc.querySelector === "function"
            ? doc.querySelector('meta[name="color-scheme"]')
            : null;
        if (meta) {
          metaColorScheme =
            meta.content ||
            (typeof meta.getAttribute === "function"
              ? meta.getAttribute("content") || ""
              : "");
        }
      } catch (e) {
        metaColorScheme = "";
      }

      return colorApi.isNativeDarkSample({
        htmlBg,
        bodyBg,
        bodyColor,
        metaColorScheme,
      });
    }

    function processElement(el) {
      if (!el || el.nodeType !== 1 || scanned.has(el)) return;
      const tagName = String(el.tagName || "").toUpperCase();
      if (SKIP_TAGS.has(tagName)) return;
      scanned.add(el);

      const style = win.getComputedStyle(el);
      if (!style || style.display === "none" || style.visibility === "hidden") {
        return;
      }

      const hasBackgroundImage = Boolean(
        style.backgroundImage && style.backgroundImage !== "none",
      );

      let isSmallSvg = false;
      let svgFillOrColor = null;
      if (tagName === "SVG") {
        let rect = null;
        try {
          rect =
            typeof el.getBoundingClientRect === "function"
              ? el.getBoundingClientRect()
              : null;
        } catch (e) {
          rect = null;
        }
        isSmallSvg = Boolean(
          rect &&
            rect.width > 0 &&
            rect.width <= 64 &&
            rect.height > 0 &&
            rect.height <= 64,
        );
        svgFillOrColor =
          style.fill && style.fill !== "none" ? style.fill : style.color;
        if (isSmallSvg) {
          const shapeColor = resolveSmallSvgShapeColor(el);
          if (shapeColor !== null) svgFillOrColor = shapeColor;
        }
      }

      const borderWidthPx =
        parseFloat(style.borderTopWidth) ||
        parseFloat(style.borderBottomWidth) ||
        parseFloat(style.borderLeftWidth) ||
        parseFloat(style.borderRightWidth) ||
        0;

      const attrs = colorApi.decideElementAttributes({
        tagName,
        bgColor: style.backgroundColor,
        textColor: style.color,
        borderColor: style.borderTopColor,
        borderWidthPx,
        hasBackgroundImage,
        isLink: tagName === "A",
        isSmallSvg,
        svgFillOrColor,
      });

      if (attrs.surface) el.dataset.tdSurface = attrs.surface;
      if (attrs.text) el.dataset.tdText = attrs.text;
      if (attrs.border) el.dataset.tdBorder = attrs.border;
      if (attrs.svg) el.dataset.tdSvg = attrs.svg;
    }

    function collectElements() {
      if (!doc.body) return [];
      if (typeof doc.body.querySelectorAll === "function") {
        try {
          return Array.from(doc.body.querySelectorAll("*"));
        } catch (e) {
          return [];
        }
      }
      if (typeof doc.createTreeWalker === "function") {
        try {
          const showElement =
            win.NodeFilter && win.NodeFilter.SHOW_ELEMENT
              ? win.NodeFilter.SHOW_ELEMENT
              : 1;
          const walker = doc.createTreeWalker(doc.body, showElement);
          const elements = [];
          let node = walker.nextNode();
          while (node) {
            elements.push(node);
            node = walker.nextNode();
          }
          return elements;
        } catch (e) {
          return [];
        }
      }
      return [];
    }

    function scheduleDrain() {
      if (drainScheduled || pendingQueue.length === 0) return;
      drainScheduled = true;
      requestFrameFn(function () {
        drainScheduled = false;
        drainPendingQueue();
      });
    }

    function drainPendingQueue() {
      if (disabled) {
        pendingQueue.length = 0;
        return;
      }
      const batch = pendingQueue.splice(0, batchSize);
      for (const el of batch) processElement(el);
      if (pendingQueue.length > 0) scheduleDrain();
    }

    function onMutations(mutations) {
      if (disabled) return;
      for (const mutation of mutations || []) {
        const added = mutation && mutation.addedNodes
          ? Array.from(mutation.addedNodes)
          : [];
        for (const node of added) {
          if (!node || node.nodeType !== 1) continue;
          pendingQueue.push(node);
          if (typeof node.querySelectorAll === "function") {
            try {
              for (const descendant of Array.from(node.querySelectorAll("*"))) {
                pendingQueue.push(descendant);
              }
            } catch (e) {
              // Ignore unqueryable nodes; the node itself is still queued.
            }
          }
        }
      }
      scheduleDrain();
    }

    function startObserver() {
      if (observer || !ObserverCtor || !doc.body) return;
      observer = new ObserverCtor(onMutations);
      observer.observe(doc.body, { childList: true, subtree: true });
    }

    function cacheNativeDarkTopFrame() {
      if (
        win === win.top &&
        win.location &&
        win.location.hostname &&
        browserApi &&
        browserApi.runtime &&
        typeof browserApi.runtime.sendMessage === "function"
      ) {
        try {
          const pending = browserApi.runtime.sendMessage({
            type: "CACHE_NATIVE_DARK",
            hostname: win.location.hostname,
          });
          if (pending && typeof pending.catch === "function") {
            pending.catch(() => {});
          }
        } catch (e) {
          // Fire-and-forget: background may not be listening yet.
        }
      }
    }

    function disableNative() {
      disabled = true;
      if (doc.documentElement) doc.documentElement.dataset.tdDisabled = "1";
      callReleaseShield();
      if (observer) observer.disconnect();
      pendingQueue.length = 0;
      cacheNativeDarkTopFrame();
    }

    function runInitialPass() {
      if (disabled) return;
      if (!isForcedSmart() && probeNativeDark()) {
        disableNative();
        return;
      }

      const elements = collectElements();
      const startedAt = nowFn();
      for (let i = 0; i < elements.length; i += 1) {
        if (nowFn() - startedAt >= scanBudgetMs) {
          for (let j = i; j < elements.length; j += 1) {
            pendingQueue.push(elements[j]);
          }
          break;
        }
        processElement(elements[i]);
      }

      callReleaseShield();
      scheduleDrain();
      startObserver();
    }

    function onLoad() {
      if (disabled) return;
      if (!isForcedSmart() && probeNativeDark()) {
        disableNative();
        return;
      }
      for (const el of collectElements()) {
        if (!scanned.has(el)) pendingQueue.push(el);
      }
      scheduleDrain();
    }

    function stop() {
      disabled = true;
      if (doc.documentElement) doc.documentElement.dataset.tdDisabled = "1";
      callReleaseShield();
      if (observer) observer.disconnect();
      pendingQueue.length = 0;
      drainScheduled = false;
    }

    function onMessage(message) {
      if (message && message.type === "TD_DISABLE_LIVE") {
        stop();
        return Promise.resolve({ ok: true });
      }
      return undefined;
    }

    function start() {
      if (started) return;
      started = true;
      if (
        browserApi &&
        browserApi.runtime &&
        browserApi.runtime.onMessage &&
        typeof browserApi.runtime.onMessage.addListener === "function"
      ) {
        browserApi.runtime.onMessage.addListener(onMessage);
      }
      if (typeof win.addEventListener === "function") {
        win.addEventListener("load", onLoad, { once: true });
      }
      if (doc.readyState === "loading" && typeof doc.addEventListener === "function") {
        doc.addEventListener(
          "DOMContentLoaded",
          function () {
            runInitialPass();
          },
          { once: true },
        );
      } else {
        runInitialPass();
      }
    }

    return {
      probeNativeDark,
      processElement,
      runInitialPass,
      start,
      stop,
    };
  }

  const api = { createScannerController };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TrulyDark = Object.assign(root.TrulyDark || {}, api);
    if (typeof document !== "undefined" && typeof window !== "undefined") {
      try {
        const browserGlobal =
          typeof browser !== "undefined" ? browser : root.browser;
        const releaseShield =
          root.TrulyDarkBoot && root.TrulyDarkBoot.releaseShield
            ? root.TrulyDarkBoot.releaseShield
            : undefined;
        createScannerController({
          doc: document,
          win: window,
          browserApi: browserGlobal,
          colorApi: root.TrulyDark,
          constants: root.TrulyDark,
          releaseShield: releaseShield,
        }).start();
      } catch (error) {
        console.error("Truly Dark scanner failed to start", error);
      }
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
