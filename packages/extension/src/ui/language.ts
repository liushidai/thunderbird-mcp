const preference = "thunder-mcp.ui.language";
type Language = "zh-CN" | "en";
let language: Language = "zh-CN";
const listeners: Array<() => void> = [];

export function t(zh: string, en: string): string {
  return language === "en" ? en : zh;
}

export function onLanguageChange(refresh: () => void) {
  listeners.push(refresh);
}

// Capture only marked UI labels, before loading any mail or client data.
// Updating them in place preserves input values, focus and pending decisions.
export function initLanguage() {
  const button = document.getElementById("language")!;
  const labels = Array.from(document.querySelectorAll<HTMLElement>("[data-en]"), element => ({
    element, zh: element.textContent ?? "", en: element.dataset.en!,
  }));
  const attributes = ["aria-label", "placeholder"].flatMap(name =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-en-" + name + "]"), element => ({
      element, name, zh: element.getAttribute(name)!, en: element.getAttribute("data-en-" + name)!,
    })));

  function apply(next: Language) {
    language = next;
    document.documentElement.lang = language;
    button.textContent = t("English", "简体中文");
    button.lang = t("en", "zh-CN");
    button.title = t("切换到英文", "Switch to Simplified Chinese");
    for (const { element, zh, en } of labels) element.textContent = t(zh, en);
    for (const { element, name, zh, en } of attributes) element.setAttribute(name, t(zh, en));
    for (const refresh of listeners) refresh();
  }

  // Both extension tabs share the same origin. If storage is unavailable,
  // the switch still works for the lifetime of the page.
  let initial: Language = "zh-CN";
  try {
    if (window.localStorage.getItem(preference) === "en") initial = "en";
  } catch {}
  apply(initial);
  button.addEventListener("click", () => {
    apply(language === "en" ? "zh-CN" : "en");
    try { window.localStorage.setItem(preference, language); } catch {}
  });
  window.addEventListener("storage", event => {
    if (event.key !== preference && event.key !== null) return;
    const next = event.newValue === "en" ? "en" : "zh-CN";
    if (language !== next) apply(next);
  });
}
