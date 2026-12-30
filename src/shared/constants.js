(function (root) {
  "use strict";

  const STORAGE_KEY = "tdState";
  const STATE_VERSION = 1;
  const MAX_NATIVE_CACHE_ENTRIES = 500;
  const SHIELD_TIMEOUT_MS = 150;
  const SCAN_BUDGET_MS = 25;
  const MUTATION_BATCH_SIZE = 150;
  const SITE_MODES = Object.freeze({
    AUTO: "auto",
    SMART: "smart",
    INVERT: "invert",
    OFF: "off",
  });
  const SCRIPT_IDS = Object.freeze({
    SMART: "td-smart",
    SMART_FORCED: "td-smart-forced",
    INVERT: "td-invert",
  });
  const MESSAGE_TYPES = Object.freeze({
    GET_POPUP_STATE: "GET_POPUP_STATE",
    SET_GLOBAL_ENABLED: "SET_GLOBAL_ENABLED",
    SET_SITE_MODE: "SET_SITE_MODE",
    CACHE_NATIVE_DARK: "CACHE_NATIVE_DARK",
    CLEAR_NATIVE_CACHE: "CLEAR_NATIVE_CACHE",
    TD_DISABLE_LIVE: "TD_DISABLE_LIVE",
  });

  const api = {
    STORAGE_KEY,
    STATE_VERSION,
    MAX_NATIVE_CACHE_ENTRIES,
    SHIELD_TIMEOUT_MS,
    SCAN_BUDGET_MS,
    MUTATION_BATCH_SIZE,
    SITE_MODES,
    SCRIPT_IDS,
    MESSAGE_TYPES,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TrulyDark = Object.assign(root.TrulyDark || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
