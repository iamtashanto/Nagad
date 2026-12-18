import { readPreference, savePreference } from "./preferences.js";

export function initLanguage() {
  const button = document.getElementById("lang-toggle-btn");
  if (!button) return;

  let language = readPreference("lang") === "bn" ? "bn" : "en";
  function apply() {
    const bangla = language === "bn";
    document
      .querySelectorAll("[data-lang-en][data-lang-bn]")
      .forEach((element) => {
        element.textContent = element.getAttribute(
          bangla ? "data-lang-bn" : "data-lang-en",
        );
        element.lang = language;
      });

    const label = button.querySelector(".lang-label");
    label.textContent = bangla ? "English" : "বাংলা";
    label.lang = bangla ? "en" : "bn";
    button.lang = label.lang;
    button.setAttribute(
      "aria-label",
      bangla ? "Switch to English" : "বাংলায় দেখুন",
    );
  }

  button.addEventListener("click", () => {
    language = language === "bn" ? "en" : "bn";
    apply();
    savePreference("lang", language);
  });
  apply();
}
