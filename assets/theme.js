"use strict";

(() => {
  const root = document.documentElement;
  const browserColor = document.querySelector('meta[name="theme-color"]');
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  const storageKey = "ixion-theme";
  let preference;
  let themeSwitch;

  try {
    preference = localStorage.getItem(storageKey);
  } catch {
    // The switch still works when browser storage is unavailable.
  }

  const applyTheme = () => {
    const dark = preference === "dark" || (preference !== "light" && systemTheme.matches);
    root.dataset.theme = dark ? "dark" : "light";
    browserColor.content = dark ? "#151419" : "#f8f7f4";
    themeSwitch?.setAttribute("aria-checked", String(dark));
  };

  applyTheme();
  systemTheme.addEventListener("change", applyTheme);
  window.addEventListener("storage", (event) => {
    if (event.key === storageKey || event.key === null) {
      preference = event.newValue;
      applyTheme();
    }
  });

  document.addEventListener("DOMContentLoaded", () => {
    themeSwitch = document.querySelector(".theme-switch");
    if (!themeSwitch) return;
    applyTheme();
    themeSwitch.hidden = false;

    themeSwitch.addEventListener("click", () => {
      preference = root.dataset.theme === "dark" ? "light" : "dark";
      applyTheme();
      try {
        localStorage.setItem(storageKey, preference);
      } catch {
        // Keep the choice for the current page.
      }
    });
  });
})();
