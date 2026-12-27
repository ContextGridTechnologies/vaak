// Run in the head before the Cloudflare Pages beacon injected at the end of the body.
(() => {
  const key = "vaak.excludeAnalytics";
  const internal = navigator.webdriver || !["vaak.dev", "www.vaak.dev"].includes(location.hostname);
  const exclude = location.pathname === "/privacy" && location.hash === "#exclude-this-browser";
  let disabled = exclude;
  let storageAvailable = true;
  try {
    if (exclude) localStorage.setItem(key, "1");
    disabled = localStorage.getItem(key) === "1";
  } catch {
    storageAvailable = false;
    disabled = true;
  }

  if (disabled || internal) {
    // Pages adds its own third-party script. Keep first-party UI scripts working.
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "script-src-elem 'self' 'unsafe-inline'";
    document.head.append(policy);
  } else {
    function countInstaller(event) {
      const link = event.target.closest("a[data-installer]");
      if (!link || !event.isTrusted || event.defaultPrevented || event.button > 1) return;
      try {
        if (localStorage.getItem(key) === "1") return;
      } catch {
        return;
      }
      // Never delay navigation or replace the native GitHub download.
      fetch("/signals/download/" + link.dataset.installer + ".txt", {
        keepalive: true, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      }).catch(() => {});
    }
    document.addEventListener("click", countInstaller);
    document.addEventListener("auxclick", countInstaller);
  }

  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.getElementById("analytics-toggle");
    if (!toggle) return;
    if (exclude) history.replaceState(null, "", "#website-analytics");
    toggle.hidden = false;
    toggle.textContent = disabled ? "Website analytics off · Turn on" : "Turn off website analytics";
    if (!storageAvailable || internal) {
      toggle.disabled = true;
      toggle.textContent = "Website analytics off for this session";
      return;
    }
    toggle.addEventListener("click", () => {
      try {
        if (disabled) localStorage.removeItem(key);
        else localStorage.setItem(key, "1");
        location.reload();
      } catch {
        toggle.textContent = "Could not save this setting. Check your browser’s site permissions.";
      }
    });
  });
})();
