(function (root) {
  "use strict";

  if (root.TrulyDark && root.TrulyDark.createSyncController && root.browser) {
    const controller = root.TrulyDark.createSyncController(root.browser);

    root.browser.runtime.onInstalled.addListener(() =>
      controller.syncFromStorage(),
    );
    root.browser.runtime.onStartup.addListener(() =>
      controller.syncFromStorage(),
    );
    root.browser.runtime.onMessage.addListener((message) =>
      controller.handleMessage(message),
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
