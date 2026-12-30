(function () {
  "use strict";

  var STATUS_LABELS = {
    "disabled-global": "Paused",
    "unsupported-url": "Protected page",
    off: "Off",
    "native-dark": "Native Dark (skipped)",
    smart: "Smart Dark",
    invert: "Invert Fallback",
  };

  var state = {
    globalEnabled: true,
    hostname: null,
    mode: "auto",
    isCachedNativeDark: false,
    effectiveStatus: "smart",
    tabId: null,
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function render() {
    var toggle = byId("global-toggle");
    toggle.setAttribute("aria-checked", state.globalEnabled ? "true" : "false");
    toggle.textContent = state.globalEnabled ? "On" : "Off";

    byId("site-host").textContent =
      state.hostname || "Protected Firefox page";
    byId("site-status").textContent =
      STATUS_LABELS[state.effectiveStatus] || state.effectiveStatus || "…";

    var controlsDisabled = !state.globalEnabled || !state.hostname;
    var modeButtons = document.querySelectorAll("[data-mode]");
    for (var i = 0; i < modeButtons.length; i += 1) {
      var button = modeButtons[i];
      button.disabled = controlsDisabled;
      var isActive = button.getAttribute("data-mode") === state.mode;
      button.classList.toggle("active", isActive);
      button.setAttribute("aria-pressed", isActive ? "true" : "false");
    }

    byId("redetect-site").hidden = !state.isCachedNativeDark;
  }

  async function refresh() {
    var tabs = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    var tab = tabs && tabs[0] ? tabs[0] : null;
    state.tabId = tab && typeof tab.id === "number" ? tab.id : null;

    var hostname = TrulyDark.normalizeHostname((tab && tab.url) || "");
    var response = await browser.runtime.sendMessage({
      type: "GET_POPUP_STATE",
      hostname: hostname,
    });

    if (response && response.ok) {
      state.globalEnabled = response.globalEnabled;
      state.hostname = response.hostname;
      state.mode = response.mode;
      state.isCachedNativeDark = response.isCachedNativeDark;
      state.effectiveStatus = response.effectiveStatus;
    }
    render();
  }

  async function send(message) {
    await browser.runtime.sendMessage(message);
    await refresh();
  }

  byId("global-toggle").addEventListener("click", function () {
    send({
      type: "SET_GLOBAL_ENABLED",
      enabled: !state.globalEnabled,
      tabId: state.tabId,
    }).catch(function () {});
  });

  var modeButtons = document.querySelectorAll("[data-mode]");
  for (var i = 0; i < modeButtons.length; i += 1) {
    modeButtons[i].addEventListener("click", function (event) {
      send({
        type: "SET_SITE_MODE",
        hostname: state.hostname,
        mode: event.currentTarget.getAttribute("data-mode"),
        tabId: state.tabId,
      }).catch(function () {});
    });
  }

  byId("redetect-site").addEventListener("click", function () {
    send({
      type: "CLEAR_NATIVE_CACHE",
      hostname: state.hostname,
      tabId: state.tabId,
    }).catch(function () {});
  });

  byId("clear-cache").addEventListener("click", function () {
    send({
      type: "CLEAR_NATIVE_CACHE",
      hostname: null,
      tabId: state.tabId,
    }).catch(function () {});
  });

  refresh().catch(function () {
    byId("site-status").textContent = "Unavailable";
  });
})();
