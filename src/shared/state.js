(function (root) {
  "use strict";

  const constants =
    typeof module !== "undefined" && module.exports
      ? require("./constants.js")
      : root.TrulyDark || {};
  const STATE_VERSION = constants.STATE_VERSION || 1;
  const MAX_NATIVE_CACHE_ENTRIES = constants.MAX_NATIVE_CACHE_ENTRIES || 500;
  const SITE_MODES = constants.SITE_MODES || {
    AUTO: "auto",
    SMART: "smart",
    INVERT: "invert",
    OFF: "off",
  };
  const SCRIPT_IDS = constants.SCRIPT_IDS || {
    SMART: "td-smart",
    SMART_FORCED: "td-smart-forced",
    INVERT: "td-invert",
  };

  const HOSTNAME_RE =
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

  function isPlainObject(value) {
    return (
      value !== null && typeof value === "object" && !Array.isArray(value)
    );
  }

  function isValidIpv4(host) {
    const parts = host.split(".");
    if (parts.length !== 4) return false;
    return parts.every((part) => {
      if (!/^\d+$/.test(part)) return false;
      const n = Number(part);
      return n >= 0 && n <= 255;
    });
  }

  function validateHostname(host) {
    if (!host) return null;
    if (host.includes(":") || host.includes("[") || host.includes("]")) {
      return null;
    }
    if (host === "localhost") return host;
    if (/^[0-9.]+$/.test(host) && host.includes(".")) {
      return isValidIpv4(host) ? host : null;
    }
    return HOSTNAME_RE.test(host) ? host : null;
  }

  function createDefaultState() {
    return {
      version: STATE_VERSION,
      globalEnabled: true,
      siteModes: {},
      nativeDarkCache: {},
    };
  }

  function normalizeHostname(input) {
    if (typeof input !== "string") return null;
    const trimmed = input.trim();
    if (!trimmed) return null;

    let host = trimmed;
    if (trimmed.includes("://")) {
      let url;
      try {
        url = new URL(trimmed);
      } catch (e) {
        return null;
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      host = url.hostname || "";
    } else if (
      trimmed.includes("/") ||
      trimmed.includes(":") ||
      trimmed.includes("[") ||
      trimmed.includes("]") ||
      trimmed.includes("@") ||
      /\s/.test(trimmed)
    ) {
      return null;
    }

    host = host.toLowerCase();
    if (host.endsWith(".")) host = host.slice(0, -1);
    if (!host) return null;
    return validateHostname(host);
  }

  function hostnameToMatchPattern(hostname) {
    const normalized = normalizeHostname(hostname);
    return normalized ? "*://" + normalized + "/*" : null;
  }

  function sanitizeState(raw) {
    const state = createDefaultState();
    if (!isPlainObject(raw)) return state;

    if (typeof raw.globalEnabled === "boolean") {
      state.globalEnabled = raw.globalEnabled;
    }

    if (isPlainObject(raw.siteModes)) {
      for (const [key, mode] of Object.entries(raw.siteModes)) {
        const host = normalizeHostname(key);
        if (!host) continue;
        if (
          mode === SITE_MODES.SMART ||
          mode === SITE_MODES.INVERT ||
          mode === SITE_MODES.OFF
        ) {
          state.siteModes[host] = mode;
        }
      }
    }

    if (isPlainObject(raw.nativeDarkCache)) {
      for (const [key, value] of Object.entries(raw.nativeDarkCache)) {
        const host = normalizeHostname(key);
        if (!host) continue;
        if (value === true) {
          state.nativeDarkCache[host] = true;
        }
      }
    }

    return state;
  }

  function setSiteMode(state, hostname, mode) {
    const host = normalizeHostname(hostname);
    const validModes = [
      SITE_MODES.AUTO,
      SITE_MODES.SMART,
      SITE_MODES.INVERT,
      SITE_MODES.OFF,
    ];
    if (!host || !validModes.includes(mode)) return state;

    const base = sanitizeState(state);
    const siteModes = { ...base.siteModes };
    if (mode === SITE_MODES.AUTO) {
      delete siteModes[host];
    } else {
      siteModes[host] = mode;
    }
    return { ...base, siteModes };
  }

  function cacheNativeDark(state, hostname) {
    const host = normalizeHostname(hostname);
    if (!host) return { state, cached: false };

    const mode = state && state.siteModes ? state.siteModes[host] : undefined;
    if (
      mode === SITE_MODES.SMART ||
      mode === SITE_MODES.INVERT ||
      mode === SITE_MODES.OFF
    ) {
      return { state, cached: false };
    }
    if (state && state.nativeDarkCache && state.nativeDarkCache[host] === true) {
      return { state, cached: false };
    }

    const base = sanitizeState(state);
    const nativeDarkCache = { ...base.nativeDarkCache, [host]: true };
    while (
      Object.keys(nativeDarkCache).length > MAX_NATIVE_CACHE_ENTRIES
    ) {
      delete nativeDarkCache[Object.keys(nativeDarkCache)[0]];
    }
    return { state: { ...base, nativeDarkCache }, cached: true };
  }

  function clearNativeCache(state, hostname) {
    const base = sanitizeState(state);
    if (hostname === null || hostname === undefined) {
      return { ...base, nativeDarkCache: {} };
    }
    const host = normalizeHostname(hostname);
    if (!host) return { ...base };
    const nativeDarkCache = { ...base.nativeDarkCache };
    delete nativeDarkCache[host];
    return { ...base, nativeDarkCache };
  }

  function getEffectiveStatus(state, hostname) {
    const clean = sanitizeState(state);
    if (!clean.globalEnabled) return "disabled-global";
    const host = normalizeHostname(hostname);
    if (!host) return "unsupported-url";
    const mode = clean.siteModes[host];
    if (mode === SITE_MODES.OFF) return "off";
    if (mode === SITE_MODES.INVERT) return "invert";
    if (mode === SITE_MODES.SMART) return "smart";
    if (clean.nativeDarkCache[host] === true) return "native-dark";
    return "smart";
  }

  function toSortedUniquePatterns(hosts) {
    const patterns = new Set();
    for (const host of hosts) {
      const pattern = hostnameToMatchPattern(host);
      if (pattern) patterns.add(pattern);
    }
    return [...patterns].sort();
  }

  function buildScriptPlan(state) {
    const clean = sanitizeState(state);
    if (!clean.globalEnabled) {
      return { colorSchemeValue: null, scripts: [] };
    }

    const offHosts = [];
    const invertHosts = [];
    const forcedSmartHosts = [];
    for (const [host, mode] of Object.entries(clean.siteModes)) {
      if (mode === SITE_MODES.OFF) offHosts.push(host);
      else if (mode === SITE_MODES.INVERT) invertHosts.push(host);
      else if (mode === SITE_MODES.SMART) forcedSmartHosts.push(host);
    }

    const nativeDarkHosts = Object.keys(clean.nativeDarkCache).filter(
      (host) => {
        const mode = clean.siteModes[host];
        return (
          mode !== SITE_MODES.SMART &&
          mode !== SITE_MODES.INVERT &&
          mode !== SITE_MODES.OFF
        );
      },
    );

    const smartExcludes = toSortedUniquePatterns([
      ...offHosts,
      ...nativeDarkHosts,
      ...forcedSmartHosts,
      ...invertHosts,
    ]);
    const forcedSmartMatches = toSortedUniquePatterns(forcedSmartHosts);
    const invertMatches = toSortedUniquePatterns(invertHosts);

    const smartScript = {
      id: SCRIPT_IDS.SMART,
      matches: ["http://*/*", "https://*/*"],
      ...(smartExcludes.length > 0 ? { excludeMatches: smartExcludes } : {}),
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
    };

    const scripts = [smartScript];
    if (forcedSmartMatches.length > 0) {
      scripts.push({
        id: SCRIPT_IDS.SMART_FORCED || "td-smart-forced",
        matches: forcedSmartMatches,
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
    }
    if (invertMatches.length > 0) {
      scripts.push({
        id: SCRIPT_IDS.INVERT,
        matches: invertMatches,
        css: ["src/content/invert-fallback.css"],
        js: ["src/shared/constants.js", "src/content/invert-boot.js"],
        cssOrigin: "user",
        runAt: "document_start",
        allFrames: false,
        persistAcrossSessions: true,
      });
    }

    return { colorSchemeValue: "dark", scripts };
  }

  const api = {
    createDefaultState,
    normalizeHostname,
    hostnameToMatchPattern,
    sanitizeState,
    setSiteMode,
    cacheNativeDark,
    clearNativeCache,
    getEffectiveStatus,
    buildScriptPlan,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TrulyDark = Object.assign(root.TrulyDark || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
