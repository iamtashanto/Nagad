import { readPreference, savePreference } from "./preferences.js";

export function initTabs() {
  document.querySelectorAll("[data-tabs-group]").forEach((group) => {
    const buttons = group.querySelectorAll("[data-tab-target]");
    const panels = group.querySelectorAll("[data-tab-panel]");

    buttons.forEach((button) => {
      button.addEventListener("click", () => {
        buttons.forEach((item) =>
          item.setAttribute("aria-pressed", String(item === button)),
        );
        const example = button.dataset.tabTarget;
        panels.forEach((panel) =>
          panel.classList.toggle("hidden", panel.dataset.tabPanel !== example),
        );
      });
    });
  });

  const buttons = [...document.querySelectorAll("[data-pm]")];
  if (!buttons.length) return;

  const snippets = document.querySelectorAll("[data-pm-snippet]");
  const copy = document.querySelector("[data-install-copy]");

  function activate(manager) {
    buttons.forEach((button) =>
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.pm === manager),
      ),
    );
    snippets.forEach((snippet) => {
      const active = snippet.dataset.pmSnippet === manager;
      snippet.classList.toggle("hidden", !active);
      if (active) copy?.setAttribute("data-copy-target", snippet.id);
    });
  }

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      activate(button.dataset.pm);
      savePreference("preferred-pm", button.dataset.pm);
    });
  });

  const saved = readPreference("preferred-pm");
  activate(
    buttons.some((button) => button.dataset.pm === saved) ? saved : "pnpm",
  );
}
