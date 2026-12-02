import { createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { RAIL_PX } from "./behavior/resize";
import { useTip } from "./behavior/tip";

// What a sidebar that narrows to its rail (`Workspace collapsible`) needs in the browser: the hints of its symbols, and
// the menus and the focus of what a change of its state takes away. `attachWorkspace` loads this module for such a
// sidebar only, so no other page carries it.

export type RailParts = {
  /** The sidebar changed its state: closes its open menu and hands on the focus of `lost`, or of what it held itself. */
  settle: (lost?: Element | null) => void;
  stop: () => void;
};

/** Each symbol of the rail says its name beside it; the name is the symbol's own already, so the hint only shows it. */
const Hints = (props: { aside: HTMLElement }) => {
  const aside = props.aside;
  const [hint, setHint] = createSignal("");
  const [rtl, setRtl] = createSignal(false);
  const hinted = new Map<HTMLElement, { title: string | null; letGo: () => void }>();
  const places = new Map<string, HTMLElement>();
  let made = 0;
  const say = (place: HTMLElement | undefined) => {
    const name = place?.getAttribute("aria-label") ?? place?.querySelector(".k2-ni-name")?.textContent ?? "";
    const count = place?.querySelector(".k2-ni-count")?.textContent;
    return count ? `${name} · ${count}` : name;
  };
  const tip = useTip(() => ({ onPayloadChange: (payload) => setHint(say(places.get(String(payload)))) }), "visual");
  const hintAll = () => {
    const symbols = new Set(
      aside.clientWidth > 0 && aside.clientWidth <= RAIL_PX
        ? aside.querySelectorAll<HTMLElement>(".k2-ni:not([data-fold]), :is(.k2-nav-primary, .k2-nav-rail) > .k2-btn")
        : [],
    );
    for (const [place, hint] of hinted) {
      // a name that changes meanwhile comes with a title of its own: the latest one is what the open sidebar shows
      if (symbols.has(place) && place.hasAttribute("title")) {
        hint.title = place.getAttribute("title");
        place.removeAttribute("title");
      }
      if (symbols.has(place)) continue;
      hint.letGo();
      hinted.delete(place);
    }
    for (const place of symbols) {
      if (hinted.has(place)) continue;
      made += 1;
      const key = String(made);
      places.set(key, place);
      // the browser's own hint would show beside it; it comes back with the open sidebar
      const title = place.getAttribute("title");
      place.removeAttribute("title");
      const unbind = tip.bindTrigger(place, key);
      hinted.set(place, {
        title,
        letGo: () => {
          unbind();
          places.delete(key);
          // a title that came in this very task is the latest one
          const last = hinted.get(place)?.title ?? null;
          if (last !== null && !place.hasAttribute("title")) place.setAttribute("title", last);
        },
      });
    }
    setRtl(getComputedStyle(aside).direction === "rtl");
  };
  const narrowed = new ResizeObserver(hintAll);
  narrowed.observe(aside);
  const changed = new MutationObserver(hintAll);
  changed.observe(aside, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });
  onCleanup(() => {
    narrowed.disconnect();
    changed.disconnect();
    for (const hint of hinted.values()) hint.letGo();
  });
  return (
    <tip.Popup class="k2-tip" data-k2-part="Popover" side={rtl() ? "left" : "right"} sideOffset={8} collisionPadding={8} aria-hidden="true">
      {hint()}
    </tip.Popup>
  );
};

/** `focus`: what had the focus as the frame attached, which this module may hear of later. */
export const mountRail = (aside: HTMLElement, seam: HTMLElement, host: HTMLElement, focus: Element | null): RailParts => {
  const box = document.createElement("div");
  box.style.display = "contents";
  host.append(box);
  const unmount = render(() => <Hints aside={aside} />, box);

  const stops: (() => void)[] = [];
  const shown = (part: Element) => part.getClientRects().length > 0;
  let held: Element | null = null;
  const hold = (element: Element | null) => {
    if (element && (aside.contains(element) || seam === element)) held = element;
  };
  hold(focus);
  hold(document.activeElement);
  const holds = () => hold(document.activeElement);
  // the browser lets go of what is hidden now: that focus is still to be handed on
  const lets = () => {
    if (held && shown(held)) held = null;
  };
  for (const part of [aside, seam]) {
    part.addEventListener("focusin", holds);
    part.addEventListener("focusout", lets);
    stops.push(() => {
      part.removeEventListener("focusin", holds);
      part.removeEventListener("focusout", lets);
    });
  }

  // An open menu of the sidebar closes as its place moves. A focus on what this state does not show (a fold, a symbol's
  // menu, on the phone the whole sidebar) goes to the seam, to a place that stands, or to the host's own way to them.
  const settle = (lost: Element | null = null) => {
    hold(lost);
    const menu = aside.querySelector<HTMLElement>('[data-slot$="-trigger"][aria-haspopup][aria-expanded="true"]');
    menu?.click();
    const from = menu ?? held;
    if (!from || shown(from)) return;
    held = null;
    const places = aside.querySelectorAll<HTMLElement>('[aria-current="page"], a[href], button:not([disabled])');
    const host = document.querySelector<HTMLElement>("[data-k2-workspace-layout]")?.dataset.navigation;
    const target = [seam, ...places, ...(host ? document.querySelectorAll<HTMLElement>(host) : [])].find(shown);
    const hand = () => {
      const now = document.activeElement ?? document.body;
      if (now === document.body || now === from) target?.focus();
    };
    if (menu) target?.focus();
    else hand();
    // a menu gives its focus back once it has closed, to a button that is gone by now
    requestAnimationFrame(hand);
  };

  // The room may take or give the open sidebar too, and a phone's width takes all of it. In the next frame, never in the
  // observer's own turn, which WebKit reports as a resize loop once something there watches sizes itself.
  let state: string | undefined;
  const look = () => {
    const now = !aside.clientWidth ? "away" : aside.clientWidth <= RAIL_PX ? "rail" : "open";
    if (now !== state) settle();
    state = now;
  };
  const sizes = new ResizeObserver(() => requestAnimationFrame(look));
  sizes.observe(aside);

  return {
    settle,
    stop: () => {
      sizes.disconnect();
      // a sidebar that stays without its rail (its Nav holds something without a symbol now) lets go of the menu too
      if (aside.isConnected) settle();
      for (const stop of stops) stop();
      unmount();
      box.remove();
    },
  };
};
