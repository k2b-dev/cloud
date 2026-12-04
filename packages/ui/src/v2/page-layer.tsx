import { createRenderEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { setLayerOrigin } from "./behavior/layer-origin";
import { darkScopes } from "./colors";

/**
 * Calls `seen` on the changes `options` names in `target` (an attribute filter alone means attributes), with `around`
 * also in every element around it up to the page, until the owner ends.
 */
const watch = (target: Element | null, seen: () => void, options: MutationObserverInit, around?: boolean) => {
  const observer = new MutationObserver(seen);
  for (; target; target = around ? target.parentElement : null) observer.observe(target, options);
  onCleanup(() => observer.disconnect());
};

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
    // or a page around it that changes its theme or colour meanwhile (its attributes). A closed layer watches nothing
    // and keeps the last look, so a closing popup does not change it.
    // The layer's children are already in it here (a row menu's layer comes only with its opening popup, #5605): the
    // state starts from them, the watch follows what changes after.
    const anyOpen = () => !!layer.querySelector("[data-open]");
    const [open, setOpen] = createSignal(anyOpen());
    watch(layer, () => setOpen(anyOpen()), { subtree: true, childList: true, attributeFilter: ["data-open"] });
    createRenderEffect(() => {
      const source = open() && props.from()?.closest(".k2-ui");
      if (!source || !source.isConnected) return;
      const copy = () => {
        // the theme the scope has, however it got it (its own `.dark` or `data-theme`, or the page's), named on the
        // layer: under body it would else take the page's
        const theme = source.matches(darkScopes) ? "dark" : "light";
        if (theme !== layer.dataset.theme) layer.dataset.theme = theme;
        const app = getComputedStyle(source).getPropertyValue("--k2-app").trim();
        // an empty value removes the property
        if (app !== layer.style.getPropertyValue("--k2-app")) layer.style.setProperty("--k2-app", app);
      };
      copy();
      // the scope's theme also comes from around it (a `.dark` page, a `data-theme` above it, as the system's theme
      // switches it): the attributes that give a theme or a colour, of the scope and of the few elements around it, up
      // to the page; a busy mark or a label that changes there costs nothing
      watch(source, copy, { attributeFilter: ["class", "data-theme", "style"] }, true);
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
