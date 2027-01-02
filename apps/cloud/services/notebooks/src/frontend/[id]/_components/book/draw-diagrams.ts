import { mermaidConfig } from "@k2b/cloud/browser/mermaid";
import { renderMermaid } from "@k2b/editor/markdown/mermaid-render";
import { enhanceBookMermaid } from "./book-mermaid";

/** Draws the diagrams of a Book article that still show their source, until `signal` ends; then the source is back. */
export const drawBookDiagrams = async (root: HTMLElement, signal: AbortSignal, errorText: string): Promise<void> => {
  if (!root.querySelector(".notebook-book-mermaid")) return;
  const isDark = document.documentElement.classList.contains("dark");
  const mermaid = await import("mermaid").then((module) => module.default).catch(() => null);
  if (signal.aborted || !root.isConnected) return;
  if (!mermaid) {
    await enhanceBookMermaid(
      root,
      async () => {
        throw new Error("Diagram renderer unavailable");
      },
      signal,
      errorText,
    );
    return;
  }
  // SVG images cannot render HTML labels.
  const config = { ...mermaidConfig({ dark: isDark }), htmlLabels: false };
  await enhanceBookMermaid(
    root,
    async (source, id) => {
      const scratch = document.createElement("div");
      scratch.style.position = "absolute";
      scratch.style.left = "-100000px";
      scratch.setAttribute("aria-hidden", "true");
      document.body.append(scratch);
      const remove = () => scratch.remove();
      signal.addEventListener("abort", remove, { once: true });
      try {
        return (await renderMermaid(mermaid, config, id, source, scratch)).svg;
      } finally {
        signal.removeEventListener("abort", remove);
        remove();
      }
    },
    signal,
    errorText,
  );
};
