import { createRenderEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { setLayerOrigin } from "./behavior/layer-origin";

/**
 * Popups that belong to a thing rather than to a place: the context menu of a row, the tip of a button. Rendered
 * beside the thing they would stand inside its structure, a role="menu" in a list and a sibling that turns the thing
 * into "not the last child", which moves edges. Here they stand at the end of the page in a v2 scope of their own,
 * with the theme and the app colour of the thing's scope, also when the thing comes later or its scope changes; the
 * scope has no box (`display: contents`), the popups sit in the top layer. Only once the page is live, so the server
 * and the first render in the browser show the same.
 */
export const PageLayer = (props: { from: () => Element | undefined; children: JSX.Element }) => {
  const [live, setLive] = createSignal(false);
  onMount(() => setLive(true));
  const scope = (layer: HTMLDivElement) => {
    layer.className = "k2-ui";
    layer.style.display = "contents";
    setLayerOrigin(layer, props.from);
    // the thing may come later (the row a table's menu is aimed at), and its scope with it; a thing that went keeps
    // the last look, so a closing popup does not change it. A scope that changes its theme or colour meanwhile (its
    // `data-theme`, `class` or `style`) is followed by one observer per layer.
    createRenderEffect(() => {
      const source = props.from()?.closest(".k2-ui");
      if (!source) return;
      const copy = () => {
        const theme = source.getAttribute("data-theme");
        if (theme) layer.setAttribute("data-theme", theme);
        else layer.removeAttribute("data-theme");
        const app = getComputedStyle(source).getPropertyValue("--k2-app").trim();
        if (app) layer.style.setProperty("--k2-app", app);
        else layer.style.removeProperty("--k2-app");
      };
      copy();
      const observer = new MutationObserver(copy);
      observer.observe(source, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
      onCleanup(() => observer.disconnect());
    });
  };
  return (
    <Show when={live()}>
      <Portal mount={document.body} ref={scope}>
        {props.children}
      </Portal>
    </Show>
  );
};
