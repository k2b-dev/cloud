// The preview also opens on its own. Inside Fibel, inherit the chosen theme, including future changes.
const host = window.frameElement?.ownerDocument;
const inherited = () => host?.body.dataset.theme ?? (host?.documentElement.classList.contains("dark") ? "dark" : "light");

export function initialTheme() {
  return host ? inherited() : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function observeTheme(apply) {
  if (!host) return;
  const observer = new MutationObserver(() => apply(inherited()));
  const subscribe = () => {
    observer.observe(host.documentElement, { attributes: true, attributeFilter: ["class"] });
    observer.observe(host.body, { attributes: true, attributeFilter: ["data-theme"] });
  };
  subscribe();
  window.addEventListener("pagehide", () => observer.disconnect());
  window.addEventListener("pageshow", subscribe);
}

// Only the surrounding preview links to the current component. All entered data stays in this document.
export function reflect(scene) {
  const frame = window.frameElement;
  if (frame) frame.dataset.scene = scene;
}
