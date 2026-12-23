import { createEffect, createRenderEffect, createSignal, onCleanup, onMount } from "solid-js";
import { HeadSearchContext, type HeadSearchKit, Input, type InputProps } from "./controls";
import { safeProps } from "./safe-props";
import { headEnd, listenForSearch } from "./search-shortcut";
import { tipText } from "./tips";

// The search of a head (look rule 31) lives here, not in `controls.tsx`: an `Input` elsewhere, the nav's search among
// them, loads none of its code. The app brings it with `HeadSearch`, as a tree comes with `navTree`.

/**
 * What a head's search adds to its `Input`:
 * - its words (`data-filled`): it folds to its symbol only while it is empty and has no focus. They come from the
 *   server's first page; the field is read again on mount (a value the browser restored, or one typed before the
 *   script ran), on typing and when the focus leaves (a caller that set `input.value` itself);
 * - pressed while empty, a short overlay over its neighbours (`data-overlay`), so nothing beside it moves or folds
 *   while the person types; its place lifts its cut for that while only (`data-k2-open-search`);
 * - an open menu at its end (a filter) keeps it open (`data-held`): the menu marks the field it stands in (`Menu`, #6134);
 * - "/" opens it, and Escape leaves it on every width and keeps its words.
 * Attributes its owner sets, so no `:has()` restyles the page. The words are known on the server, the rest in the
 * browser only: the server's page has no focus.
 */
const useHeadSearch: HeadSearchKit = (props, end) => {
  let box: HTMLElement | undefined;
  const [filled, setFilled] = createSignal(Boolean(props.value));
  createRenderEffect(() => setFilled(Boolean(props.value)));
  // the field itself, not a field inside its end
  const own = (target: EventTarget | null | undefined): target is HTMLInputElement =>
    target instanceof HTMLInputElement && target.parentElement === box && target.type !== "hidden";
  const readFilled = () => {
    const input = box?.querySelector(":scope > input:not([type='hidden'])");
    if (own(input)) setFilled(input.value !== "");
  };
  const [place, setPlace] = createSignal<HTMLElement>();
  const [overlay, setOverlay] = createSignal(false);
  onMount(() => {
    readFilled();
    const parent = box?.parentElement;
    if (!box || !parent?.matches(headEnd)) return;
    setPlace(parent);
    listenForSearch();
  });
  createEffect(() => {
    const at = place();
    if (!at) return;
    at.toggleAttribute("data-k2-open-search", overlay());
    onCleanup(() => at.removeAttribute("data-k2-open-search"));
  });
  return {
    ref: (element: HTMLElement) => {
      box = element;
    },
    "data-head-search": "",
    get "data-filled"() {
      return filled() ? "" : undefined;
    },
    get "data-overlay"() {
      return overlay() ? "" : undefined;
    },
    // one with more at its end (a filter) is more than a search: it keeps its field
    get "data-with-end"() {
      return end() !== undefined ? "" : undefined;
    },
    // folded, it is a symbol: it says its name in the tip
    get "data-k2-tip"() {
      return end() !== undefined || overlay() || filled() ? undefined : tipText(props.label);
    },
    onFocusIn: () => setOverlay((now) => now || (place() !== undefined && !filled())),
    onFocusOut: (event: FocusEvent & { currentTarget: HTMLElement }) => {
      readFilled();
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOverlay(false);
    },
    onInput: (event: InputEvent & { target: Element }) => {
      if (own(event.target)) setFilled(event.target.value !== "");
    },
    // after the field's own keys (and the app's `onKeyDown`), which reach the field before its box
    onKeyDown: (event: KeyboardEvent & { target: Element }) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !place() || !own(event.target)) return;
      event.preventDefault();
      event.target.blur();
    },
  };
};

/**
 * The search of a head: an `Input type="search"` in the `end` of a pane's or a workspace's head `Bar`, named by its
 * `label`, which is also its hint and its placeholder; `icon` is `search` unless set. It stands as its symbol (36 px,
 * like an icon button) while it is empty, on every width. From 1024 px a press or "/" opens the field as a short
 * overlay over its neighbours, growing to the left from its place, until the focus leaves; its words then keep the
 * field open at its width in the row (also on the server's page), and the bar folds around it. Empty, it folds back
 * to its symbol. One with an `end` (such as a filter) keeps its field there, and an open menu at its end keeps it
 * open. On the phone a tap opens it over the head; its words keep it there. Escape leaves it on every width and keeps
 * its words, unless `onKeyDown` takes Escape itself with `preventDefault`. Its code comes with this part: a page whose
 * heads have no search loads none of it.
 */
export const HeadSearch = (incoming: InputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  // its own field takes the kit first (`Input` asks before it makes its end); a search inside the end gets none
  let taken = false;
  const once: HeadSearchKit = (field, end) => {
    if (taken) return;
    taken = true;
    return useHeadSearch(field, end);
  };
  return (
    <HeadSearchContext.Provider value={once}>
      <Input {...props} type="search" icon={props.icon ?? "search"} placeholder={props.placeholder ?? props.label} />
    </HeadSearchContext.Provider>
  );
};
