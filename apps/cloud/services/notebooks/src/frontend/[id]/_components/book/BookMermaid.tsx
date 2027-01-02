import { useLocale } from "@k2b/ui";
import { onCleanup, onMount } from "solid-js";
import { BOOK_CONTENT_EVENT } from "./book-state";
import { drawBookDiagrams } from "./draw-diagrams";
import { bookMessages } from "./messages";

/** Optional enhancement: the article is complete and readable without this island. */
export default function BookMermaid(props: { rootId: string }) {
  const locale = useLocale();
  onMount(() => {
    let currentController: AbortController | undefined;
    let isDark = document.documentElement.classList.contains("dark");
    const render = async () => {
      currentController?.abort();
      isDark = document.documentElement.classList.contains("dark");
      const controller = new AbortController();
      currentController = controller;
      const root = document.getElementById(props.rootId);
      if (root) await drawBookDiagrams(root, controller.signal, bookMessages.resolve([locale()]).t.diagramError);
    };
    void render();
    window.addEventListener(BOOK_CONTENT_EVENT, render);
    const themeObserver = new MutationObserver(() => {
      if (document.documentElement.classList.contains("dark") !== isDark) void render();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    onCleanup(() => {
      themeObserver.disconnect();
      currentController?.abort();
      window.removeEventListener(BOOK_CONTENT_EVENT, render);
    });
  });
  return null;
}
