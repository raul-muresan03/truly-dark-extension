(function (root) {
  "use strict";

  const deps =
    typeof module !== "undefined" && module.exports
      ? {
          constants: require("../shared/constants.js"),
          state: require("../shared/state.js"),
        }
      : root.TrulyDark || {};
  const constants =
    deps.STORAGE_KEY !== undefined ? deps : deps.constants || {};
  const stateApi = deps.buildScriptPlan ? deps : deps.state || {};
  const STORAGE_KEY = constants.STORAGE_KEY || "tdState";
  const SCRIPT_IDS = constants.SCRIPT_IDS || {
    SMART: "td-smart",
    SMART_FORCED: "td-smart-forced",
    INVERT: "td-invert",
  };
  const { sanitizeState, setSiteMode, cacheNativeDark, clearNativeCache, getEffectiveStatus, buildScriptPlan, normalizeHostname } =
    stateApi;

  function createSyncController(browserApi) {
    const browser =
      browserApi || (typeof globalThis !== "undefined" ? globalThis.browser : undefined);
    let syncQueue = Promise.resolve();

    // Serializes whole read-modify-write cycles, not just applyStateToBrowser:
    // concurrent mutations must never load the same stale state and overwrite
    // each other's save. Tasks must call applyNow, never the queued wrapper.
    function enqueue(task) {
      const result = syncQueue.then(task, task);
      syncQueue = result.catch(() => {});
      return result;
    }

    async function loadState() {
      const result = await browser.storage.local.get(STORAGE_KEY);
      return sanitizeState(result ? result[STORAGE_KEY] : undefined);
    }

    async function saveState(state) {
      await browser.storage.local.set({ [STORAGE_KEY]: state });
    }

    function normalizeScriptForCompare(script) {
      return {
        id: script.id,
        matches: Array.isArray(script.matches) ? [...script.matches].sort() : [],
        excludeMatches: Array.isArray(script.excludeMatches)
          ? [...script.excludeMatches].sort()
          : [],
        css: Array.isArray(script.css) ? [...script.css] : [],
        js: Array.isArray(script.js) ? [...script.js] : [],
        cssOrigin: script.cssOrigin || "author",
        runAt: script.runAt || "document_idle",
        allFrames: Boolean(script.allFrames),
        persistAcrossSessions: script.persistAcrossSessions !== false,
      };
    }

    function scriptsMatch(registeredOwn, desired) {
      if (registeredOwn.length !== desired.length) return false;
      const byId = new Map(
        registeredOwn.map((s) => [s.id, normalizeScriptForCompare(s)]),
      );
      for (const spec of desired) {
        const current = byId.get(spec.id);
        if (!current) return false;
        if (
          JSON.stringify(current) !==
          JSON.stringify(normalizeScriptForCompare(spec))
        ) {
          return false;
        }
      }
      return true;
    }

    async function applyNow(state) {
      const registered =
        (await browser.scripting.getRegisteredContentScripts()) || [];
      const ownIds = Object.values(SCRIPT_IDS);
      const ownRegistered = registered.filter(
        (script) => script && ownIds.includes(script.id),
      );
      const plan = buildScriptPlan(state);

      try {
        if (plan.colorSchemeValue === "dark") {
          await browser.browserSettings.overrideContentColorScheme.set({
            value: "dark",
          });
        } else {
          await browser.browserSettings.overrideContentColorScheme.clear({});
        }
      } catch (error) {
        console.error("Truly Dark: overrideContentColorScheme failed", error);
      }

      if (scriptsMatch(ownRegistered, plan.scripts)) {
        return;
      }

      const ids = ownRegistered.map((script) => script.id);
      if (ids.length > 0) {
        await browser.scripting.unregisterContentScripts({ ids });
      }

      if (plan.scripts.length > 0) {
        await browser.scripting.registerContentScripts(plan.scripts);
      }
    }

    function applyStateToBrowser(state) {
      return enqueue(() => applyNow(state));
    }

    function syncFromStorage() {
      return enqueue(async () => {
        const state = await loadState();
        await applyNow(state);
        return state;
      });
    }

    async function notifyTabAfterChange(tabId, action) {
      if (typeof tabId !== "number") return;
      try {
        if (action === "disable") {
          await browser.tabs.sendMessage(tabId, { type: "TD_DISABLE_LIVE" });
        } else if (action === "reload") {
          await browser.tabs.reload(tabId);
        }
      } catch (error) {
        // Tab may not have a content script or may be privileged; ignore.
      }
    }

    async function handleMessage(message) {
      if (!message || typeof message.type !== "string") {
        return { ok: false, error: "Unknown message type" };
      }

      switch (message.type) {
        case "GET_POPUP_STATE": {
          const state = await loadState();
          const hostname = normalizeHostname(message.hostname);
          return {
            ok: true,
            globalEnabled: state.globalEnabled,
            hostname,
            mode: hostname ? state.siteModes[hostname] || "auto" : "auto",
            isCachedNativeDark: hostname
              ? state.nativeDarkCache[hostname] === true
              : false,
            effectiveStatus: getEffectiveStatus(state, message.hostname),
          };
        }

        case "SET_GLOBAL_ENABLED": {
          const enabled = message.enabled === true;
          return enqueue(async () => {
            const state = await loadState();
            const nextState = { ...state, globalEnabled: enabled };
            await saveState(nextState);
            await applyNow(nextState);
            await notifyTabAfterChange(
              message.tabId,
              enabled ? "reload" : "disable",
            );
            return { ok: true, globalEnabled: enabled };
          });
        }

        case "SET_SITE_MODE": {
          const hostname = normalizeHostname(message.hostname);
          const validModes = ["auto", "smart", "invert", "off"];
          if (!hostname || !validModes.includes(message.mode)) {
            return { ok: false, error: "Invalid hostname or mode" };
          }
          return enqueue(async () => {
            const state = await loadState();
            const nextState = setSiteMode(state, hostname, message.mode);
            await saveState(nextState);
            await applyNow(nextState);
            await notifyTabAfterChange(
              message.tabId,
              message.mode === "off" ? "disable" : "reload",
            );
            return { ok: true, hostname, mode: message.mode };
          });
        }

        case "CACHE_NATIVE_DARK": {
          return enqueue(async () => {
            const state = await loadState();
            const result = cacheNativeDark(state, message.hostname);
            if (result.cached) {
              await saveState(result.state);
              await applyNow(result.state);
            }
            return { ok: true, cached: result.cached === true };
          });
        }

        case "CLEAR_NATIVE_CACHE": {
          return enqueue(async () => {
            const state = await loadState();
            const nextState = clearNativeCache(state, message.hostname);
            await saveState(nextState);
            await applyNow(nextState);
            await notifyTabAfterChange(message.tabId, "reload");
            return { ok: true };
          });
        }

        default:
          return { ok: false, error: "Unknown message type" };
      }
    }

    return {
      loadState,
      saveState,
      applyStateToBrowser,
      syncFromStorage,
      notifyTabAfterChange,
      handleMessage,
    };
  }

  const api = { createSyncController };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TrulyDark = Object.assign(root.TrulyDark || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
