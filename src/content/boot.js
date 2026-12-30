(function () {
  "use strict";

  if (typeof document === "undefined" || !document.documentElement) return;

  var rootEl = document.documentElement;
  rootEl.dataset.tdShield = "1";

  var timeoutMs =
    (typeof globalThis !== "undefined" &&
      globalThis.TrulyDark &&
      globalThis.TrulyDark.SHIELD_TIMEOUT_MS) ||
    150;

  var released = false;
  var timer = setTimeout(releaseShield, timeoutMs);

  function releaseShield() {
    if (released) return;
    released = true;
    clearTimeout(timer);
    delete rootEl.dataset.tdShield;
  }

  globalThis.TrulyDarkBoot = { releaseShield: releaseShield };
})();
