import { initNavigation } from "./navigation.js";
import { initTheme } from "./theme.js";
import { initLanguage } from "./lang.js";
import { initTabs } from "./tabs.js";
import { initCopyButtons } from "./copy.js";

document.addEventListener("DOMContentLoaded", () => {
  initNavigation();
  initTheme();
  initLanguage();
  initTabs();
  initCopyButtons();
});
