import { createRenderEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { setLayerOrigin } from "./behavior/layer-origin";
import { darkScopes } from "./colors";

/**
 * Popups that belong to a thing rather than to a place: the context menu of a row, the tip of a button. Rendered
 * beside the thing they would stand inside its structure, a role="menu" in a list and a sibling that turns the thing
 * into "not the last child", which moves edges. Here they stand at the end of the page in a v2 scope of their own,
 * with the theme and the app colour of the thing's scope while a popup is open, also when the thing comes later or its
 * scope changes meanwhile; the scope has no box (`display: contents`), the popups sit in the top layer. Only once the
 * page is live, so the server and the first render in the browser show the same.
 */
export const PageLayer = (props: { from: () => Element | undefined; children: JSX.Element }) => {
  const [live, setLive] = createSignal(false);
  onMount(() => setLive(true));
  const scope = (layer: HTMLDivElement) => {
    layer.className = "k2-ui";
    layer.style.display = "contents";
    setLayerOrigin(layer, props.from);
    // Only while a popup in the layer is open (core marks it `data-open`) does the layer take its look from the thing's
    // scope: on opening, as the thing and its scope are now (a row a table's menu was aimed at since), and from a scope
    // that changes its theme or colour meanwhile (`data-theme`, `class`, `style`). A closed layer watches nothing and
    // keeps the last look, so a closing popup does not change it.
    const [open, setOpen] = createSignal(false);
    const popups = new MutationObserver(() => setOpen(layer.querySelector("[data-open]") !== null));
    popups.observe(layer, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-open"] });
    onCleanup(() => popups.disconnect());
    createRenderEffect(() => {
      if (!open()) return;
      const source = props.from()?.closest(".k2-ui");
      if (!source?.isConnected) return;
      const copy = () => {
        // the theme the scope has, however it got it (its own `.dark` or `data-theme`, or the page's), named on the
        // layer: under body it would else take the page's
        const theme = source.matches(darkScopes) ? "dark" : "light";
        if (theme !== layer.getAttribute("data-theme")) layer.setAttribute("data-theme", theme);
        const app = getComputedStyle(source).getPropertyValue("--k2-app").trim();
        if (app !== layer.style.getPropertyValue("--k2-app")) {
          if (app) layer.style.setProperty("--k2-app", app);
          else layer.style.removeProperty("--k2-app");
        }
      };
      copy();
      const scope = new MutationObserver(copy);
      scope.observe(source, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
      onCleanup(() => scope.disconnect());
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
