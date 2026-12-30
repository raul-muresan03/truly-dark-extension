(function () {
  "use strict";

  if (
    typeof browser === "undefined" ||
    !browser.runtime ||
    !browser.runtime.onMessage
  ) {
    return;
  }

  browser.runtime.onMessage.addListener(function (message) {
    if (message && message.type === "TD_DISABLE_LIVE") {
      if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.dataset.tdDisabled = "1";
      }
      return Promise.resolve({ ok: true });
    }
    return undefined;
  });
})();
